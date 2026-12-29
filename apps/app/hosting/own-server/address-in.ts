const decodedPart = (part: string): string => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

// Decoded one time. Everything that looks at an address must look at this one, or a coded letter
// would pass one rule and not the next.
export const addressIn = (url: string): string =>
  new URL(url).pathname.split("/").map(decodedPart).join("/");
