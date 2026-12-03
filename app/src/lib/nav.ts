// Moving around inside the app. The shell and the pages each keep their own part of the
// address, and all of them listen for "popstate", so one helper can send any of them anywhere.

import { useEffect, useRef } from "react";

/** Goes to an address inside the app, such as "/mail?thread=abc", without loading the page again. */
export function navigate(url: string) {
  history.pushState(null, "", url);
  dispatchEvent(new PopStateEvent("popstate"));
}

/** Tells the shell a number it shows beside a section, when a page knows it before the next check. */
export function setBadge(section: "mail" | "chat", count: number) {
  dispatchEvent(new CustomEvent("workspace:badge", { detail: { [section]: count } }));
}

/**
 * Lets a page open one exact item from the address, such as /tasks?task=12.
 * `handle` gets the query when the page opens and whenever the address changes
 * while the page is showing. The keys named here are then taken out of the
 * address, so a reload does not open the item again and the page's own use of
 * the address is left alone.
 */
export function useDeepLink(section: string, keys: string[], handle: (query: URLSearchParams) => void) {
  const latest = useRef(handle);
  latest.current = handle;
  const names = keys.join(",");
  useEffect(() => {
    const look = () => {
      if ((location.pathname.split("/")[1] || "home") !== section) return;
      const query = new URLSearchParams(location.search);
      const wanted = names.split(",").filter((key) => query.has(key));
      if (!wanted.length) return;
      const rest = new URLSearchParams(query);
      for (const key of wanted) rest.delete(key);
      const text = rest.toString();
      history.replaceState(null, "", `${location.pathname}${text ? `?${text}` : ""}`);
      latest.current(query);
    };
    look();
    addEventListener("popstate", look);
    return () => removeEventListener("popstate", look);
  }, [section, names]);
}
