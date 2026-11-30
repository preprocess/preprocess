import { SkeletonCircle, SkeletonField, SkeletonLine } from "../settings/kit";

/**
 * The case's work in its loading shape, while the room waits on the case's
 * runtime: the thread's messages, or the Review and Run views' rows.
 */
export function CaseWorkSkeleton({
  shape,
}: Readonly<{ shape: "thread" | "rows" }>) {
  return (
    <div
      aria-busy="true"
      aria-label="Loading the case's work"
      className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-5 py-5"
    >
      {shape === "thread"
        ? [180, 260, 140].map((width) => (
            <div className="flex gap-3" key={width}>
              <SkeletonCircle size={24} />
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <SkeletonLine role="caption" width={96} />
                <SkeletonLine width={width} />
                <SkeletonLine width={width * 0.6} />
              </div>
            </div>
          ))
        : [120, 160, 96, 140].map((width) => (
            <div className="flex flex-col gap-1.5" key={width}>
              <SkeletonLine role="caption" width={width} />
              <SkeletonField />
            </div>
          ))}
    </div>
  );
}
