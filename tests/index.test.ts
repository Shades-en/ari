import { describe, expect, it } from "vitest";

import { createAri, name } from "../src/index.js";

describe("ari", () => {
  it("exports the package name", () => {
    expect(name).toBe("ari");
  });

  it("createAri returns a named instance", () => {
    expect(createAri()).toEqual({ name: "ari" });
  });
});
