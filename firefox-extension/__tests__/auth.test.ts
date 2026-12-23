/** @jest-environment node */
import { createHmac } from "node:crypto";
import {
  createNonce,
  getMessageSignature,
  verifyMessageSignature,
} from "../auth";

describe("auth", () => {
  const signature = createHmac("sha256", "secret")
    .update("message é")
    .digest("hex");

  it("should sign as the server does", async () => {
    expect(await getMessageSignature("message é", "secret")).toBe(signature);
  });

  it("should accept only the signature of the message", async () => {
    const verify = (message: string, value: unknown, secret: string) =>
      verifyMessageSignature(message, value, secret);

    expect(await verify("message é", signature, "secret")).toBe(true);
    expect(await verify("message", signature, "secret")).toBe(false);
    expect(await verify("message é", signature, "other")).toBe(false);
    expect(await verify("message é", signature.slice(2), "secret")).toBe(false);
    expect(await verify("message é", undefined, "secret")).toBe(false);
  });

  it("should refuse an empty secret", async () => {
    await expect(getMessageSignature("message", "")).rejects.toThrow("empty");
    await expect(
      verifyMessageSignature("message", signature, "")
    ).rejects.toThrow("empty");
  });

  it("should create a new nonce each time", () => {
    expect(createNonce()).toMatch(/^[a-f0-9]{64}$/);
    expect(createNonce()).not.toBe(createNonce());
  });
});
