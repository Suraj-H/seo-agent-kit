/** Only a path on this site may follow a sign-in. Anything else goes to the start page. */
export function nextPath(value: string | string[] | undefined): string {
  if (typeof value !== "string" || !value.startsWith("/")) return "/";
  try {
    const url = new URL(value, "https://internal.invalid");
    // "/.//other.example" stays on this origin here, but its cleaned path starts with "//" and would leave the site.
    return url.origin === "https://internal.invalid" && !url.pathname.startsWith("//") ? url.pathname + url.search : "/";
  } catch {
    return "/";
  }
}
