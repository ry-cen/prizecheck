/** The address of a report's or a review's evidence when it can be shown as a link: only http(s) ever is. */
export const safeLink = (value: string | null | undefined) =>
  value && /^https?:\/\//i.test(value) ? value : undefined;
