/**
 * Deterministic demonstration router shared by the loopback server and static
 * deployment adapter. It is intentionally not a general-purpose LLM.
 */
function toolCall(name, args, messages) {
  const turn = messages.filter((message) => message.role === "tool").length + 1;
  return {
    id: `call_${name}_${turn}`,
    type: "function",
    function: { name, arguments: JSON.stringify(args) }
  };
}

function extractCatalog(inquiry) {
  let value = inquiry;
  for (let index = 0; index < 3 && typeof value === "string"; index += 1) {
    try { value = JSON.parse(value); } catch { break; }
  }
  return value?.response?.data || value?.data || null;
}

function lastToolText(messages, name) {
  const message = [...messages].reverse().find((item) => item.role === "tool" && (!name || item.name === name));
  if (!message) return "";
  try { return JSON.parse(message.content)?.text || ""; } catch { return ""; }
}

export function scriptedRouter(body) {
  if (!Array.isArray(body.messages) || !Array.isArray(body.tools) || typeof body.model !== "string") {
    return { status: 400, error: "messages, tools, and model are required." };
  }
  if (body.model !== "local-scripted-1") return { status: 400, error: "Only the local demonstration model is available." };
  const system = body.messages.find((message) => message.role === "system")?.content || "";
  const agent = system.match(/^\[agent:([^\]]+)\]/)?.[1];
  const available = new Set(body.tools.map((tool) => tool.function?.name));
  const called = new Set(body.messages.filter((message) => message.role === "tool").map((message) => message.name));
  const user = body.messages.find((message) => message.role === "user");
  let inquiry = {};
  try { inquiry = JSON.parse(user?.content || "{}"); } catch { inquiry = {}; }
  const request = typeof inquiry.inquiry === "string" ? inquiry.inquiry : JSON.stringify(inquiry);

  const callIf = (name, args) => available.has(name) && !called.has(name)
    ? { content: null, tool_calls: [toolCall(name, args, body.messages)], finish_reason: "tool_calls" }
    : null;

  if (agent === "trip_concierge") {
    const planning = callIf("trip_planner", { inquiry: request });
    if (planning) return { status: 200, ...planning };
    if (inquiry.save === true) {
      const prior = lastToolText(body.messages, "trip_planner");
      let summary = prior;
      try { summary = JSON.parse(prior)?.summary || prior; } catch { /* use text */ }
      const saving = callIf("save_trip", { title: "Seattle rainy-day sample plan", summary: summary || "Local sample itinerary" });
      if (saving) return { status: 200, ...saving };
      const receipt = [...body.messages].reverse().find((message) => message.name === "save_trip");
      let receiptText = "";
      try { receiptText = JSON.parse(receipt?.content || "{}")?.response?.receipt?.request_id || ""; } catch { /* no receipt */ }
      return { status: 200, content: `Plan ready. ${summary || "See the itinerary below."}${receiptText ? ` Saved locally with receipt ${receiptText}.` : ""}`, finish_reason: "stop" };
    }
    const prior = lastToolText(body.messages);
    let summary = prior;
    try { summary = JSON.parse(prior)?.summary || prior; } catch { /* use text */ }
    return { status: 200, content: `Plan ready. ${summary || prior || "The peer returned no plan."}`, finish_reason: "stop" };
  }

  if (agent === "trip_planner") {
    const delegation = callIf("city_guide", { inquiry: request });
    if (delegation) return { status: 200, ...delegation };
    return { status: 200, content: lastToolText(body.messages), finish_reason: "stop" };
  }

  if (agent === "city_guide") {
    const catalog = callIf("city_catalog", { city: "Seattle", interests: ["indoor", "rainy-day"] });
    if (catalog) return { status: 200, ...catalog };
    const records = [...body.messages].reverse().find((message) => message.name === "city_catalog");
    const writer = callIf("brief_writer", { inquiry: records?.content || request });
    if (writer) return { status: 200, ...writer };
    return { status: 200, content: lastToolText(body.messages), finish_reason: "stop" };
  }

  if (agent === "brief_writer") {
    const catalog = extractCatalog(inquiry.inquiry);
    const venues = catalog?.venues || [];
    if (venues.length === 0) return { status: 200, content: JSON.stringify({ city: "Seattle", summary: "No grounded catalog records were returned.", venues: [], data_status: "demonstration-only", business_outcome: "not-verified" }), finish_reason: "stop" };
    const summary = `Rainy-day sample: ${venues.map((venue) => venue.name).join(" and ")}. Static catalog data only; hours and availability are not verified.`;
    return { status: 200, content: JSON.stringify({ city: "Seattle", summary, venues, data_status: "demonstration-only", business_outcome: "not-verified" }), finish_reason: "stop" };
  }

  return { status: 400, error: "Unknown scripted agent." };
}
