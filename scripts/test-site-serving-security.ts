import { serveSiteFiles, siteNotFound } from "../src/lib/site-serving";

const notFound = await siteNotFound('<img src=x onerror="alert(1)">').text();
if (notFound.includes('<img src=x')) throw new Error("site name was not HTML-escaped");
if (!notFound.includes("&lt;img")) throw new Error("escaped site name is missing");

let lookups = 0;
const fakeDb = {
  siteFile: {
    findUnique: async ({ where }: { where: { siteId_path: { path: string } } }) => {
      lookups += 1;
      if (where.siteId_path.path === "100%") {
        return { data: Buffer.from("safe").toString("base64"), contentType: "text/plain" };
      }
      return null;
    },
  },
} as any;

const traversal = await serveSiteFiles(fakeDb, "site_1", ["..", "private.txt"], "Customer Site");
if (traversal.status !== 404 || lookups !== 0) {
  throw new Error("path traversal was not rejected before file lookup");
}

const percentPath = await serveSiteFiles(fakeDb, "site_1", ["100%"], "Customer Site");
if (await percentPath.text() !== "safe") {
  throw new Error("literal percent filename was incorrectly decoded");
}
console.log("STATIC SITE SERVING SECURITY TESTS PASSED");
