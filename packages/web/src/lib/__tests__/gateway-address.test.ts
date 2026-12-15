import { describe, expect, it } from "vitest"
import {
  canonicalGatewayOrigin,
  gatewayAddressCandidates,
  isLocalGatewayHost,
  normalizeGatewayAddress,
} from "../gateway-address"

describe("gateway address normaliser", () => {
  it("keeps an explicit https URL", () => {
    expect(normalizeGatewayAddress("https://gateway.example.com")).toBe("https://gateway.example.com")
    expect(normalizeGatewayAddress("https://gateway.example.com:7780")).toBe("https://gateway.example.com:7780")
  })

  it("adds https to a bare domain and keeps its port", () => {
    expect(normalizeGatewayAddress("gateway.example.com")).toBe("https://gateway.example.com")
    expect(normalizeGatewayAddress("gateway.example.com:7777")).toBe("https://gateway.example.com:7777")
  })

  it("trims whitespace and drops a trailing slash or path", () => {
    expect(normalizeGatewayAddress("  gateway.example.com/  ")).toBe("https://gateway.example.com")
    expect(normalizeGatewayAddress("gateway.example.com:7777/todos")).toBe("https://gateway.example.com:7777")
    expect(normalizeGatewayAddress(" https://gateway.example.com/todos/ ")).toBe("https://gateway.example.com")
  })

  it("keeps an explicit http URL, including a LAN address", () => {
    expect(gatewayAddressCandidates("http://192.168.1.4:7779")).toEqual(["http://192.168.1.4:7779"])
    expect(gatewayAddressCandidates("http://127.0.0.1:7779")).toEqual(["http://127.0.0.1:7779"])
  })

  it("accepts localhost:port and tries https before http", () => {
    expect(gatewayAddressCandidates("localhost:7777")).toEqual([
      "https://localhost:7777",
      "http://localhost:7777",
    ])
    expect(normalizeGatewayAddress("localhost:7777")).toBe("https://localhost:7777")
  })

  it("offers an http fallback only for a bare host that looks local", () => {
    for (const bare of [
      "192.168.1.4:7779",
      "10.0.0.4:7779",
      "172.16.0.4:7779",
      "169.254.1.4:7779",
      "100.64.1.4:7779",
      "gateway.local:7779",
      "gateway.tailnet.ts.net",
      "localhost:7779",
      "[::1]:7779",
      "[fd7a:115c:a1e0::1]:7779",
    ]) {
      expect(gatewayAddressCandidates(bare), bare).toEqual([
        normalizeGatewayAddress(bare),
        `http://${normalizeGatewayAddress(bare).replace(/^https:\/\//, "")}`,
      ])
    }
    expect(gatewayAddressCandidates("gateway.example.com")).toEqual(["https://gateway.example.com"])
    expect(gatewayAddressCandidates("gateway.example.com:7777")).toEqual(["https://gateway.example.com:7777"])
  })

  it("does not downgrade an explicit scheme", () => {
    expect(gatewayAddressCandidates("https://localhost:7777/todos")).toEqual(["https://localhost:7777"])
    expect(gatewayAddressCandidates("http://gateway.example.com")).toEqual(["http://gateway.example.com"])
  })

  it("classifies loopback, private, mDNS and Tailscale hosts as local", () => {
    for (const host of ["localhost", "app.local", "box.ts.net", "127.0.0.1", "192.168.1.4", "100.100.1.1", "::1", "fd7a:115c:a1e0::1"]) {
      expect(isLocalGatewayHost(host), host).toBe(true)
    }
    for (const host of ["gateway.example.com", "8.8.8.8", "100.63.255.255", "2001:db8::1"]) {
      expect(isLocalGatewayHost(host), host).toBe(false)
    }
  })

  it("rejects malformed input with an error naming the accepted formats", () => {
    for (const input of [
      "",
      "   ",
      "not a url",
      "http://",
      "ftp://gateway.example.com",
      "gateway.example.com:notaport",
      "user@gateway.example.com",
      "https://user:secret@gateway.example.com",
      "gateway.example.com?token=x",
      "gateway.example.com#x",
      "gateway..example.com",
    ]) {
      expect(() => normalizeGatewayAddress(input), JSON.stringify(input)).toThrow(
        "Invalid gateway address. Enter a gateway address like https://gateway.example.com or gateway.example.com:7777.",
      )
    }
  })

  it("keeps the strict stored-origin parser separate from typed addresses", () => {
    expect(canonicalGatewayOrigin("https://gateway.example.com:7780")).toBe("https://gateway.example.com:7780")
    expect(() => canonicalGatewayOrigin("gateway.example.com")).toThrow("Invalid native gateway origin")
    expect(() => canonicalGatewayOrigin("https://gateway.example.com/todos")).toThrow("Native gateway profiles require a bare origin")
  })
})
