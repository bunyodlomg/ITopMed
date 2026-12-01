"use client";

import { createContext, useContext } from "react";

/**
 * Who owns records saved offline in this part of the app (a hash of user +
 * clinic, set by the clinic layout). Null outside a clinic workspace: forms
 * there are never saved on the device.
 */
export const OfflineOwner = createContext<string | null>(null);

export function useOfflineOwner(): string | null {
  return useContext(OfflineOwner);
}
