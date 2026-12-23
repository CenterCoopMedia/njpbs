import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import type { Principal } from "../../../packages/content-core/src/rbac";
import {
  adminDestinationStorage,
  canOpenAdminPath,
  destinationPathname,
  destinationToRestore,
  forgetDestination,
  readRememberedDestination,
  rememberDestination,
} from "../lib/route-memory";

// Keeps the tab's current Admin destination on record and, once per load, restores it when the
// address did not survive (#1031). The decisions live in lib/route-memory; this is only the
// wiring that gives them a router.
//
// Answers true while the restore is on its way. The caller keeps the loading screen up until
// then, so the default destination is never drawn first and the shell opens in the layout of the
// restored one (#1901).
//
// The remembered value is read during the first render, before the recording effect can overwrite
// it with wherever this load actually landed.
export function useDestinationMemory(principal: Principal, uid: string): boolean {
  const location = useLocation();
  const navigate = useNavigate();
  const here = `${location.pathname}${location.search}${location.hash}`;

  const [boot] = useState(() => {
    const target = destinationToRestore(here, readRememberedDestination(adminDestinationStorage(), uid));
    // Authorization is re-derived from this load's principal, never carried in the stored
    // value. A remembered route this account cannot open is dropped and the person stays on
    // the default destination, with no access notice: they did not ask for that route now.
    return {
      key: location.key,
      target: target && canOpenAdminPath(principal, destinationPathname(target)) ? target : null,
    };
  });
  const restoring = boot.target !== null && location.key === boot.key;

  useEffect(() => {
    if (boot.target) navigate(boot.target, { replace: true });
    // Once per load. The router's navigate function changes with every location.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boot]);

  useEffect(() => {
    if (!restoring) rememberDestination(adminDestinationStorage(), uid, here);
  }, [here, restoring, uid]);

  return restoring;
}

// Drop the memory when the session ends, so the next person to sign in on this tab starts at
// the default destination rather than the last one someone else was using.
export function forgetAdminDestination(): void {
  forgetDestination(adminDestinationStorage());
}
