import { useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { toast } from "sonner";
import { buttonVariants } from "@/components/ui/button";
import { Link, navigate, usePathname, withBase } from "@/lib/router";
import { supabase } from "@/lib/supabase";

// Shown under the top bar when signed in, so every section is one click away.
const sections = [
  { label: "Dashboard", href: "/dashboard" },
  { label: "Schedule", href: "/schedule" },
  { label: "School", href: "/school" },
  { label: "Work", href: "/work" },
  { label: "Workout", href: "/workout" },
  { label: "Personal", href: "/personal" },
  { label: "Goals", href: "/goals" },
  { label: "Notes", href: "/notes" },
];

export function SiteHeader() {
  const [session, setSession] = useState<Session | null>(null);
  const pathname = usePathname();

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));

    const { data: subscription } = supabase.auth.onAuthStateChange(
      (_event, session) => setSession(session),
    );

    return () => subscription.subscription.unsubscribe();
  }, []);

  async function handleLogout() {
    const { error } = await supabase.auth.signOut();
    if (error) {
      toast.error("Couldn't log out", { description: error.message });
      return;
    }
    navigate("/login");
  }

  return (
    <header className="border-b bg-background">
      <nav className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-6">
        <Link href={session ? "/dashboard" : "/"} className="text-lg font-semibold tracking-tight">
          My Schedule 360
        </Link>

        <div className="flex items-center gap-1 text-sm">
          {session ? (
            <>
              <span className="hidden px-2 text-muted-foreground sm:inline">
                {session.user.email}
              </span>
              <button
                type="button"
                onClick={handleLogout}
                className={buttonVariants({ variant: "outline" })}
              >
                Log out
              </button>
            </>
          ) : (
            <>
              <Link href="/" className={buttonVariants({ variant: "ghost" })}>
                Home
              </Link>
              <a href={withBase("/#how-it-works")} className={buttonVariants({ variant: "ghost" })}>
                How it Works
              </a>
              <Link href="/login" className={buttonVariants({ variant: "ghost" })}>
                Login
              </Link>
              <Link href="/signup" className={buttonVariants()}>
                Sign Up
              </Link>
            </>
          )}
        </div>
      </nav>

      {session && (
        <nav
          aria-label="Sections"
          className="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-4 pb-2 text-sm sm:px-6"
        >
          {sections.map((section) => {
            const active = pathname === section.href;
            return (
              <Link
                key={section.href}
                href={section.href}
                aria-current={active ? "page" : undefined}
                className={buttonVariants({
                  variant: active ? "secondary" : "ghost",
                  size: "sm",
                })}
              >
                {section.label}
              </Link>
            );
          })}
        </nav>
      )}
    </header>
  );
}
