import "server-only";
import { redirect } from "next/navigation";
import { DomainError } from "../errors";

/**
 * A clinic page that cannot be shown never answers with a bare "404": the person is sent to the
 * clinic's problem page, which says what went wrong (the error's own message: not found, not your
 * patient, the bill not settled…) and what to do. Only the error code travels in the address -
 * never record content. Anything that is not a DomainError is a real fault and is thrown on.
 */
export function explain(slug: string, e: unknown, need?: string): never {
  if (!(e instanceof DomainError)) throw e;
  explainCode(slug, e.code, need);
}

export function explainCode(slug: string, code: string, need?: string): never {
  const q = new URLSearchParams({ code });
  if (need) q.set("need", need);
  redirect(`/c/${encodeURIComponent(slug)}/problem?${q.toString()}`);
}
