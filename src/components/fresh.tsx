import { randomUUID } from "node:crypto";
import { AutoRefresh } from "./auto-refresh";
import { KeepFreshClient } from "./keep-fresh";

const newStamp = () => randomUUID();

/** Seconds a list may be shown again without asking the server. */
const MAX_AGE = 30;

/** Marks one rendering of a list screen's data; see KeepFreshClient. */
export function Fresh() {
  return <KeepFreshClient stamp={newStamp()} maxAge={MAX_AGE} />;
}

/** The same for live screens (queues): AutoRefresh that also knows how old the shown data is. */
export function LiveFresh({ seconds }: { seconds: number }) {
  return <AutoRefresh stamp={newStamp()} seconds={seconds} />;
}
