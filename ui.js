import { AgentRuntime, StreamingOpenAIRouter } from "./runtime.js";

const byId = (id) => document.getElementById(id);
const site = document.body.dataset.site;
const state = { events: [], result: null, runtime: null, peer: null, error: null, localIdentity: null };
const privateSentinel = "PRIVATE_DEMO_SENTINEL_DO_NOT_LEAK";

function busy(isBusy) {
  for (const id of ["discover-button", "run-button"]) if (byId(id)) byId(id).disabled = isBusy;
}

function showError(message) {
  state.error = message;
  const status = byId("run-status");
  status.textContent = message;
  status.classList.add("error");
}

async function fetchSameOrigin(path) {
  const url = new URL(path, document.baseURI);
  const response = await fetch(url, { credentials: "omit", redirect: "error", headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error(`${url.pathname} returned HTTP ${response.status}.`);
  if (response.url && new URL(response.url).origin !== location.origin) throw new Error("Same-origin artifact redirect changed origin and was blocked.");
  return response.json();
}

function requestConsent(details) {
  byId("consent-purpose").textContent = `Harbor wants to ${details.purpose}. No caller credentials will be attached to this public artifact request.`;
  byId("consent-origin").textContent = details.origin;
  byId("consent-method").textContent = `· ${details.method}`;
  byId("consent-url").textContent = details.url;
  byId("remember-consent").checked = false;
  byId("consent-dialog").showModal();
  return new Promise((resolve) => {
    byId("consent-dialog").addEventListener("close", () => resolve({ approved: byId("consent-dialog").returnValue === "approve", remember: byId("remember-consent").checked }), { once: true });
  });
}

function requestWriteConfirmation(proposal) {
  byId("write-description").textContent = `${proposal.action} will run on ${proposal.origin}. Request ${proposal.requestId}.`;
  byId("write-arguments").textContent = JSON.stringify(proposal.arguments, null, 2);
  byId("write-dialog").showModal();
  return new Promise((resolve) => {
    byId("write-dialog").addEventListener("close", () => resolve(byId("write-dialog").returnValue === "approve"), { once: true });
  });
}

async function actionRequest(path, args, { requestId, signal }) {
  const response = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    redirect: "error",
    headers: { "Content-Type": "application/json", "Idempotency-Key": requestId },
    body: JSON.stringify(args),
    signal
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || `Action returned HTTP ${response.status}.`);
  return payload;
}

function registerActions(runtime, staticActions = null) {
  runtime.registerAction("city_catalog", {
    description: "Read the caller origin's static demonstration catalog.",
    effect: "read",
    parameters: { type: "object", properties: { city: { type: "string" }, interests: { type: "array", items: { type: "string" } } }, required: ["city"] },
    handler: staticActions
      ? (args, context) => staticActions.city_catalog(args, context)
      : (args, context) => actionRequest("/api/catalog", args, context)
  });
  runtime.registerAction("save_trip", {
    description: "Store a trip card on the caller origin after explicit confirmation.",
    effect: "write",
    parameters: { type: "object", properties: { title: { type: "string" }, summary: { type: "string" } }, required: ["title", "summary"] },
    handler: staticActions
      ? (args, context) => staticActions.save_trip(args, context)
      : (args, context) => actionRequest("/api/trips", args, context)
  });
}

function renderNetwork(manifest, entry, network) {
  const target = byId("local-network");
  target.classList.remove("loading");
  target.replaceChildren();
  const description = document.createElement("p");
  description.className = "network-description";
  description.textContent = entry.description || network.metadata.description;
  const tags = document.createElement("div");
  tags.className = "network-meta";
  for (const label of [entry.name, `${network.tools.length} agents`, "resolved JSON/HOCON"]) {
    const tag = document.createElement("span");
    tag.className = "tag";
    tag.textContent = label;
    tags.append(tag);
  }
  const list = document.createElement("ul");
  list.className = "agent-list";
  for (const agent of network.tools) {
    const item = document.createElement("li");
    const name = document.createElement("code");
    name.textContent = agent.name;
    const role = document.createElement("span");
    role.textContent = agent.name === entry.front_man ? "front agent" : "internal agent";
    item.append(name, role);
    list.append(item);
  }
  target.append(description, tags, list);
}

function eventLabel(event) {
  const labels = {
    "network:validated": "Network validated", "consent:decision": "Consent decision", "artifact:fetch": "Public artifact fetch",
    "peer:loaded": "Peer loaded locally", "peer:invoke": "Peer invocation", "run:start": "Run started", "agent:start": "Agent started",
    "model:complete": "Streaming model turn", "tool:result": "Tool result returned", "action:call": "Site action called",
    "action:confirmation": "Write confirmation", "action:receipt": "Action response received", "agent:end": "Agent finished", "run:end": "Run finished"
  };
  return labels[event.type] || event.type;
}

function renderTrace() {
  const trace = byId("trace");
  trace.replaceChildren();
  for (const event of state.events) {
    const item = document.createElement("li");
    if (event.type.includes("error")) item.classList.add("error");
    const title = document.createElement("strong");
    title.textContent = eventLabel(event);
    const details = document.createElement("pre");
    const { type, ...rest } = event;
    details.textContent = JSON.stringify(rest);
    item.append(title, details);
    trace.append(item);
  }
  trace.scrollTop = trace.scrollHeight;
}

function renderResult(result) {
  const target = byId("result");
  target.replaceChildren();
  const text = document.createElement("p");
  text.className = "result-text";
  text.textContent = result.text;
  target.append(text);
  if (result.structured !== undefined) {
    const pre = document.createElement("pre");
    pre.className = "structured";
    pre.textContent = JSON.stringify(result.structured, null, 2);
    target.append(pre);
  }
  const meta = document.createElement("div");
  meta.className = "result-meta";
  const privateTag = document.createElement("span");
  privateTag.className = "tag";
  privateTag.textContent = `Returned private fields: ${Object.keys(result.slyData).join(", ") || "none"}`;
  const metricTag = document.createElement("span");
  metricTag.className = "tag";
  metricTag.textContent = `${result.metrics.agentInvocations} agent calls · ${result.metrics.remoteCalls} remote calls`;
  meta.append(privateTag, metricTag);
  target.append(meta);
}

async function initialize() {
  try {
    const manifestUrl = new URL("./agents/agent-manifest.json", document.baseURI);
    const manifest = await fetchSameOrigin(manifestUrl.href);
    const entry = manifest.networks[0];
    const network = await fetchSameOrigin(new URL(entry.hocon, manifestUrl).href);
    const links = await fetchSameOrigin(new URL(manifest.links || "links.json", manifestUrl).href);
    let router;
    let staticActions = null;
    if (manifest.llm_router.mode === "static") {
      const [{ StaticScriptedRouter }, { createStaticActions }] = await Promise.all([
        import("./static-router.js"),
        import("./static-actions.js")
      ]);
      router = new StaticScriptedRouter({ model: manifest.llm_router.model });
      staticActions = createStaticActions({
        catalogUrl: new URL("./catalog.json", document.baseURI).href,
        callerOrigin: location.origin
      });
    } else {
      router = new StreamingOpenAIRouter({
        baseUrl: manifest.llm_router.base_url,
        model: manifest.llm_router.model,
        callerOrigin: location.origin,
        consent: async (details) => {
          if (site === "caller") return requestConsent(details);
          return { approved: true, remember: false };
        }
      });
    }
    const runtime = new AgentRuntime({
      callerOrigin: location.origin,
      router,
      links,
      peerPolicy: manifest.peer_policy,
      consent: site === "caller" ? requestConsent : async () => ({ approved: true, remember: false }),
      confirmWrite: requestWriteConfirmation,
      logger: (event) => { state.events.push(event); renderTrace(); }
    });
    registerActions(runtime, staticActions);
    runtime.addNetwork({ url: new URL(entry.hocon, manifestUrl).href, name: entry.name, frontAgent: entry.front_man, network, local: true, links });
    state.runtime = runtime;
    state.localIdentity = `local:${entry.name}`;
    renderNetwork(manifest, entry, network);
    if (byId("router-label")) byId("router-label").textContent = `${router.model} · ${location.host}`;
    byId("run-button").disabled = false;
    byId("run-status").textContent = site === "caller" ? "Ready. Discover Atlas or run to resolve the published named link." : "Ready. This direct run uses Atlas’s local demonstration router.";
  } catch (error) {
    showError(`Setup failed: ${error.message}`);
  }
}

byId("discover-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  busy(true);
  byId("discovery-status").textContent = "Waiting for consent and exact manifest resolution…";
  try {
    const peer = await state.runtime.discover(byId("peer-url").value);
    state.peer = peer;
    const card = byId("peer-card");
    card.hidden = false;
    card.replaceChildren();
    const title = document.createElement("strong");
    title.textContent = `${peer.name} · exact match`;
    const copy = document.createElement("p");
    copy.textContent = `${peer.network.tools.length} agents loaded into Harbor’s runtime. Router inherited: ${state.runtime.router.model}.`;
    card.append(title, copy);
    byId("discovery-status").textContent = "Discovery complete. No peer code was executed.";
    byId("run-status").textContent = "Ready to run the composed network.";
  } catch (error) {
    byId("discovery-status").textContent = `${error.code || "ERROR"}: ${error.message}`;
  } finally {
    busy(false);
  }
});

byId("run-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  busy(true);
  state.result = null;
  state.error = null;
  byId("result").className = "empty-state";
  byId("result").textContent = "Running the graph in this browser…";
  byId("run-status").classList.remove("error");
  byId("run-status").textContent = "Validating composition, then executing bounded agent turns…";
  try {
    const result = await state.runtime.run(state.localIdentity, {
      inquiry: byId("inquiry").value,
      save: byId("save-trip")?.checked === true,
      slyData: site === "caller" ? { trip_id: "trip-local-42", secret_token: privateSentinel } : { trip_id: "atlas-direct-42" }
    });
    state.result = result;
    renderResult(result);
    byId("run-status").textContent = "Completed. Peer instructions remained untrusted; private context was allowlisted by destination.";
  } catch (error) {
    showError(`${error.code || "ERROR"}: ${error.message}`);
    byId("result").className = "error-box";
    byId("result").textContent = error.message;
  } finally {
    busy(false);
  }
});

window.__agenticWeb = {
  getState: () => structuredClone({ events: state.events, result: state.result, peer: state.peer ? { name: state.peer.name, identity: state.peer.identity, agents: state.peer.network.tools.map((agent) => agent.name) } : null, error: state.error }),
  getRuntime: () => state.runtime
};

initialize();
