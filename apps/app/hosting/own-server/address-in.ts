const decodedPart = (part: string): string => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

// The address in a URL, decoded one time. Everything that looks at an address must look at this one, or
// a coded letter would pass one rule and not the next. A part that cannot be decoded stays as it is: no
// file has that name, and its folder still finds the 404 page in the language of the reader.
export const addressIn = (url: string): string =>
  new URL(url).pathname.split("/").map(decodedPart).join("/");
