import type { RunActivity } from "../../../contracts/desktop-state";

export function runActivityLabel(activity: RunActivity | undefined): string {
  if (activity?.tools.length) {
    const names = new Set(activity.tools.map((tool) => tool.name));
    return `Running ${[...names].join(", ")}…`;
  }
  switch (activity?.response) {
    case "waiting":
      return "Waiting for first response…";
    case "streaming":
      return "Streaming response…";
    default:
      return "Working…";
  }
}
