"use client";

import { useEffect } from "react";
import { forgetKeptForms } from "@/lib/form-keeper";

/** On the sign-in screens: half-typed visit forms kept for this tab are dropped, so the next person signing in on this computer never sees them. */
export function ForgetTypedForms() {
  useEffect(() => forgetKeptForms(), []);
  return null;
}
