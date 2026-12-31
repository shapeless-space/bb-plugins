import { useEffect, useRef } from "react";
import { Clock3, Activity, CircleCheck, FolderClosed } from "lucide-react";
export const icons = {
  Waiting: Clock3,
  Active: Activity,
  Finished: CircleCheck,
};
export const colors = {
  Waiting: "text-amber-600 dark:text-amber-400",
  Active: "text-blue-600 dark:text-blue-400",
  Finished: "text-emerald-600 dark:text-emerald-400",
};
// Project Badges owns the portal and its live style subscription. Re-announce
// mounted project headings if it loads after the inbox or reloads while the list is open.
export function ProjectBadge({
  projectId,
  projectName,
}: {
  projectId: string;
  projectName: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const doc = element.ownerDocument;
    const detail = { element, projectId, projectName };
    function mount() {
      doc.dispatchEvent(new CustomEvent("project-badges:mount", { detail }));
    }
    doc.addEventListener("project-badges:ready", mount);
    mount();
    return () => {
      doc.removeEventListener("project-badges:ready", mount);
      doc.dispatchEvent(new CustomEvent("project-badges:unmount", { detail }));
    };
  }, [projectId, projectName]);
  return (
    <>
      <span
        ref={ref}
        aria-hidden="true"
        className="peer inline-flex shrink-0 items-center empty:hidden"
      />
      <FolderClosed
        size={16}
        aria-hidden="true"
        className="hidden shrink-0 peer-empty:block"
      />
    </>
  );
}
