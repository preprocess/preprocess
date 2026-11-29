import { useRouter } from "@tanstack/react-router";

/**
 * An in-app link to a path Home computes: a plain anchor, so middle-click
 * and "open in new tab" work, that navigates in place.
 */
export function AppLink({
  href,
  onClick,
  ...props
}: Readonly<React.ComponentProps<"a"> & { href: string }>) {
  const router = useRouter();
  return (
    <a
      {...props}
      href={href}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented || event.button !== 0) return;
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
          return;
        event.preventDefault();
        router.history.push(href);
      }}
    />
  );
}
