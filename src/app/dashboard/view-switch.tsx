import Link from "next/link";

export type ContactsView = "active" | "archived";

const VIEWS = [
  { view: "active", label: "Active", href: "/dashboard" },
  { view: "archived", label: "Archived", href: "/dashboard?view=archived" },
] as const;

export function ViewSwitch({
  view,
  counts,
}: {
  view: ContactsView;
  counts: { active: number; archived: number };
}) {
  return (
    <nav
      aria-label="Active or archived contacts"
      className="inline-flex rounded-[10px] border border-border bg-secondary p-0.5"
    >
      {VIEWS.map((item) => {
        const on = item.view === view;
        return (
          <Link
            key={item.view}
            href={item.href}
            aria-current={on ? "page" : undefined}
            className={`inline-flex h-[30px] items-center gap-1.5 rounded-lg px-3 text-sm font-medium transition-colors ${
              on
                ? "bg-card text-foreground shadow-[0_1px_2px_#0000001a]"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {item.label}
            <span className="font-normal text-muted-foreground tabular-nums">
              {counts[item.view]}
            </span>
          </Link>
        );
      })}
    </nav>
  );
}
