import { useEffect, useState, type AnchorHTMLAttributes, type MouseEvent } from "react";

// Minimal client-side router: tracks window.location.pathname and
// intercepts same-origin <Link> clicks so pages switch without a reload.

const NAVIGATE_EVENT = "app:navigate";

// Vite's base path ("/" in dev, "/Capstone/" on GitHub Pages), without the
// trailing slash. App code uses root-relative paths like "/dashboard"; these
// helpers add and strip the base so pages never need to know about it.
const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

export function withBase(to: string) {
  return to.startsWith("/") ? BASE + to : to;
}

function currentPath() {
  const { pathname } = window.location;
  const stripped = pathname.startsWith(BASE) ? pathname.slice(BASE.length) : pathname;
  return stripped || "/";
}

export function navigate(to: string) {
  window.history.pushState({}, "", withBase(to));
  window.dispatchEvent(new Event(NAVIGATE_EVENT));
}

export function usePathname() {
  const [pathname, setPathname] = useState(currentPath);

  useEffect(() => {
    const update = () => setPathname(currentPath());
    window.addEventListener("popstate", update);
    window.addEventListener(NAVIGATE_EVENT, update);
    return () => {
      window.removeEventListener("popstate", update);
      window.removeEventListener(NAVIGATE_EVENT, update);
    };
  }, []);

  return pathname;
}

type LinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & { href: string };

export function Link({ href, onClick, ...props }: LinkProps) {
  function handleClick(event: MouseEvent<HTMLAnchorElement>) {
    onClick?.(event);
    const isModified = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
    // Let the browser handle in-page anchors, new tabs, and non-left clicks.
    if (event.defaultPrevented || isModified || event.button !== 0 || href.startsWith("#")) {
      return;
    }
    event.preventDefault();
    navigate(href);
    window.scrollTo(0, 0);
  }

  return <a href={withBase(href)} onClick={handleClick} {...props} />;
}
