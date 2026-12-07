import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { isPrivateAddress } from "../src/address.ts";
import { httpFetchImage } from "../src/fetchImage.ts";
import { loopbackServer } from "./helpers.ts";

const signal = () => new AbortController().signal;
const LOOPBACK = ["127.0.0.1"];

let server: Awaited<ReturnType<typeof loopbackServer>>;
beforeAll(async () => {
  server = await loopbackServer({
    "/img": (_req, res) => {
      res.writeHead(200, { "content-type": "image/png" });
      res.end(Buffer.from([1, 2, 3]));
    },
    "/html": (_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html></html>");
    },
    "/endless": (_req, res) => {
      res.writeHead(200, { "content-type": "image/jpeg" });
      const timer = setInterval(() => res.write(Buffer.alloc(1024)), 1);
      res.on("close", () => clearInterval(timer));
    },
    "/hang": () => {},
    "/to-img": (_req, res) => {
      res.writeHead(302, { location: "/img" });
      res.end();
    },
    "/to-mapped": (_req, res) => {
      res.writeHead(302, { location: `http://[::ffff:127.0.0.1]:${server.port}/secret` });
      res.end();
    },
    "/to-private-name": (_req, res) => {
      res.writeHead(302, { location: `http://evil.test:${server.port}/secret` });
      res.end();
    },
    "/loop": (_req, res) => {
      res.writeHead(302, { location: "/loop" });
      res.end();
    },
  });
});
afterAll(() => server.close());

describe("httpFetchImage refuses private hosts", () => {
  const publicLookup = async () => ["93.184.215.14"];

  it.each([
    "http://localhost/a.jpg",
    "http://localhost./a.jpg",
    "http://LOCALHOST../a.jpg",
    "http://api.localhost/a.jpg",
    "http://printer.local/a.jpg",
    "http://metadata.internal./a.jpg",
    "http://127.1/a.jpg",
    "http://0x7f000001/a.jpg",
    "http://2130706433/a.jpg",
    "http://0.0.0.0/a.jpg",
    "http://0.1.2.3/a.jpg",
    "http://100.64.1.1/a.jpg",
    "http://198.18.0.1/a.jpg",
    "http://224.0.0.1/a.jpg",
    "http://240.0.0.1/a.jpg",
    "http://169.254.169.254/latest/meta-data",
    "http://[::]/a.jpg",
    "http://[::1]/a.jpg",
    "http://[::ffff:127.0.0.1]/a.jpg",
    "http://[::ffff:10.0.0.1]/a.jpg",
    "http://[fd00::1]/a.jpg",
    "http://[fe80::1]/a.jpg",
    "http://[ff02::1]/a.jpg",
    "http://[64:ff9b::7f00:1]/a.jpg",
    "http://[2001::1]/a.jpg",
  ])("%s", async (url) => {
    await expect(httpFetchImage(url, signal(), { lookup: publicLookup })).rejects.toThrow(/refusing to fetch a private address/);
  });

  it("refuses a public-looking name that resolves to a private address", async () => {
    const lookup = async () => ["93.184.215.14", "10.0.0.5"];
    await expect(httpFetchImage("https://images.example/a.jpg", signal(), { lookup })).rejects.toThrow(
      "refusing to fetch a private address (images.example resolves to 10.0.0.5)",
    );
  });

  it("refuses non-HTTP schemes", async () => {
    await expect(httpFetchImage("file:///etc/passwd", signal())).rejects.toThrow(/refusing to fetch file:/);
  });

  it("classifies addresses", () => {
    const publicIps = ["8.8.8.8", "93.184.215.14", "100.128.0.1", "198.20.0.1", "2606:4700::1111", "2a00:1450:4001::1"];
    for (const ip of publicIps) expect(isPrivateAddress(ip), ip).toBe(false);
    const privateIps = [
      "10.1.1.1",
      "172.31.0.1",
      "192.168.0.1",
      "100.64.0.1",
      "100.127.255.255",
      "198.18.0.1",
      "198.19.255.255",
      "224.0.0.1",
      "239.255.255.255",
      "240.0.0.1",
      "255.255.255.255",
      "169.254.169.254",
      "::",
      "::1",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "64:ff9b::1.2.3.4",
      "64:ff9b::808:808",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "fe80::1%lo0",
      "ff02::1",
      "2001::1",
      "2001:db8::1",
      "2002::1",
      "not-an-ip",
    ];
    for (const ip of privateIps) expect(isPrivateAddress(ip), ip).toBe(true);
  });
});

describe("httpFetchImage against a loopback server: nothing private is fetched", () => {
  it.each([
    ["an IPv4-mapped IPv6 literal", (port: number) => `http://[::ffff:127.0.0.1]:${port}/b`],
    ["localhost with a trailing dot", (port: number) => `http://localhost.:${port}/`],
    ["a name that resolves to loopback", (port: number) => `http://127.0.0.1.nip.io:${port}/n`],
  ])("%s", async (_label, urlFor) => {
    const before = server.hits.length;
    const lookup = async () => ["127.0.0.1"];
    await expect(httpFetchImage(urlFor(server.port), signal(), { lookup })).rejects.toThrow(/refusing to fetch a private address/);
    expect(server.hits.slice(before)).toEqual([]);
  });

  it("control: the same server does answer on the mapped address when the guard is told to allow it", async () => {
    const image = await httpFetchImage(`http://[::ffff:127.0.0.1]:${server.port}/b`, signal(), { unsafeAllowAddressesForTests: ["::ffff:7f00:1"] });
    expect(Buffer.from(image.bytes!).toString()).toBe("INTERNAL-SECRET");
  });
});

describe("httpFetchImage pins each hop to the address it checked", () => {
  it("connects to the checked address and never resolves the name again (DNS rebinding)", async () => {
    // The first answer is the one checked; any later answer would be private. `rebind.test` does not
    // resolve on the system, so a successful download proves the socket used the pinned address.
    const answers: string[] = [];
    const lookup = async () => {
      const ip = answers.length === 0 ? "127.0.0.1" : "10.0.0.1";
      answers.push(ip);
      return [ip];
    };
    const image = await httpFetchImage(`http://rebind.test:${server.port}/img`, signal(), { lookup, unsafeAllowAddressesForTests: LOOPBACK });
    expect([...image.bytes!]).toEqual([1, 2, 3]);
    expect(image.mime).toBe("image/png");
    expect(image.sha256).toBe("039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81");
    expect(answers).toEqual(["127.0.0.1"]);
  });

  it("follows a redirect and checks the new hop again", async () => {
    const asked: string[] = [];
    const lookup = async (host: string) => {
      asked.push(host);
      return LOOPBACK;
    };
    const image = await httpFetchImage(`http://images.test:${server.port}/to-img`, signal(), { lookup, unsafeAllowAddressesForTests: LOOPBACK });
    expect([...image.bytes!]).toEqual([1, 2, 3]);
    expect(asked).toEqual(["images.test", "images.test"]);
  });

  it("refuses a redirect to an IPv4-mapped loopback literal before connecting", async () => {
    const before = server.hits.length;
    const lookup = async () => LOOPBACK;
    await expect(httpFetchImage(`http://images.test:${server.port}/to-mapped`, signal(), { lookup, unsafeAllowAddressesForTests: LOOPBACK })).rejects.toThrow(
      "refusing to fetch a private address (::ffff:7f00:1)",
    );
    expect(server.hits.slice(before)).toEqual(["/to-mapped"]);
  });

  it("refuses a redirect to a name that resolves to a private address", async () => {
    const before = server.hits.length;
    const lookup = async (host: string) => (host === "evil.test" ? ["10.0.0.5"] : LOOPBACK);
    await expect(
      httpFetchImage(`http://images.test:${server.port}/to-private-name`, signal(), { lookup, unsafeAllowAddressesForTests: LOOPBACK }),
    ).rejects.toThrow("refusing to fetch a private address (evil.test resolves to 10.0.0.5)");
    expect(server.hits.slice(before)).toEqual(["/to-private-name"]);
  });

  it("stops after three redirects", async () => {
    const lookup = async () => LOOPBACK;
    await expect(httpFetchImage(`http://images.test:${server.port}/loop`, signal(), { lookup, unsafeAllowAddressesForTests: LOOPBACK })).rejects.toThrow(
      "more than 3 redirects",
    );
  });
});

describe("httpFetchImage body rules", () => {
  const opts = { lookup: async () => LOOPBACK, unsafeAllowAddressesForTests: LOOPBACK };

  it("stops reading a body with no content-length as soon as it passes the cap", async () => {
    await expect(httpFetchImage(`http://images.test:${server.port}/endless`, signal(), { ...opts, maxBytes: 4096 })).rejects.toThrow(
      "image is larger than 4096 bytes",
    );
  });

  it("refuses a response that is not an image", async () => {
    await expect(httpFetchImage(`http://images.test:${server.port}/html`, signal(), opts)).rejects.toThrow("not an image (content-type text/html)");
  });

  it("gives up at its own timeout", async () => {
    await expect(httpFetchImage(`http://images.test:${server.port}/hang`, signal(), { ...opts, timeoutMs: 100 })).rejects.toThrow(
      `image download from images.test:${server.port} timed out after 0.1 s`,
    );
  });

  it("passes the caller's abort reason through", async () => {
    const ac = new AbortController();
    const pending = httpFetchImage(`http://images.test:${server.port}/hang`, ac.signal, opts);
    setTimeout(() => ac.abort(new Error("caller gone")), 20);
    await expect(pending).rejects.toThrow("caller gone");
  });
});

describe("the test-only address allowlist cannot ship", () => {
  it("is refused when NODE_ENV is production, before any request is made", async () => {
    vi.stubEnv("NODE_ENV", "production");
    try {
      const before = server.hits.length;
      await expect(
        httpFetchImage(`http://[::ffff:127.0.0.1]:${server.port}/b`, signal(), { unsafeAllowAddressesForTests: ["::ffff:7f00:1"] }),
      ).rejects.toThrow(/not allowed when NODE_ENV is production/);
      expect(server.hits.length).toBe(before);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("an empty allowlist is fine in production, and the guard still refuses private addresses", async () => {
    vi.stubEnv("NODE_ENV", "production");
    try {
      await expect(httpFetchImage(`http://localhost.:${server.port}/`, signal(), { unsafeAllowAddressesForTests: [] })).rejects.toThrow(
        /refusing to fetch a private address/,
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
