// What every host does with the files of the build, and how one host is told.

export interface ServingRules {
  // The page that runs the app in the browser, and the addresses that get it, such as /boards/:id.
  readonly shell: string;
  readonly appAddresses: ReadonlyArray<string>;
  // Headers for the files at an address, where * stands for anything: /site/*. Every match counts.
  readonly headers: ReadonlyMap<string, Readonly<Record<string, string>>>;
}

// On every host, /name is the file name.html, and an address with no file gets the nearest 404.html
// above it, with the status 404.
export interface Host {
  // The files to add to the build, so that this host follows the rules.
  readonly filesFor: (rules: ServingRules) => ReadonlyMap<string, string>;
}
