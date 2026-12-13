import test from "node:test";
import assert from "node:assert/strict";
import { validateVideoPayload } from "../src/features/video/signal-payload.mjs";
const fingerprint = Array(32).fill("AB").join(":");
const offer =
  [
    "v=0",
    "o=- 1 1 IN IP4 127.0.0.1",
    "s=-",
    "t=0 0",
    "a=group:BUNDLE 0",
    "m=audio 9 UDP/TLS/RTP/SAVPF 111",
    "a=ice-ufrag:abcd",
    "a=ice-pwd:abcdefghijklmnopqrstuv",
    "a=fingerprint:sha-256 " + fingerprint,
    "a=setup:actpass",
    "a=mid:0",
    "a=rtcp-mux",
  ].join("\r\n") + "\r\n";
const rejected = (kind, payload) =>
  assert.throws(
    () => validateVideoPayload(kind, payload),
    (error) => error.code === "invalid_video_signal" && error.status === 400,
  );
test("video signaling accepts bounded DTLS audio/video offers and active answers", () => {
  assert.equal(validateVideoPayload("offer", offer), offer);
  assert.equal(
    validateVideoPayload("answer", offer.replace("actpass", "active")),
    offer.replace("actpass", "active"),
  );
  for (const payload of [
    offer.replace("UDP/TLS/RTP/SAVPF", "RTP/AVP"),
    offer.replace("a=fingerprint", "invalid-fingerprint"),
    offer + "m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n",
    offer + "\0",
    offer + "a=arbitrary:" + "a".repeat(66000),
    offer.replace("v=0", "v=1"),
  ])
    rejected("offer", payload);
  rejected("answer", offer);
  rejected("chat", offer);
});
test("ICE accepts IPv4, IPv6, mDNS and explicit end markers with no authority fields", () => {
  for (const host of ["192.0.2.1", "2001:db8::1", "candidate-123.local"]) {
    const payload = JSON.stringify({
      candidate: `candidate:1 1 udp 2122260223 ${host} 50000 typ host generation 0`,
      sdpMid: "0",
      sdpMLineIndex: 0,
      usernameFragment: "abcd",
    });
    assert.equal(validateVideoPayload("ice", payload), payload);
  }
  assert.equal(
    validateVideoPayload("ice", '{"candidate":""}'),
    '{"candidate":""}',
  );
  for (const value of [
    {
      candidate: "candidate:1 1 udp 123 999.1.1.1 50000 typ host",
      sdpMid: "0",
    },
    {
      candidate: "candidate:1 1 udp 123 192.0.2.1 99999 typ host",
      sdpMid: "0",
    },
    {
      candidate: "candidate:1 1 tcp 123 192.0.2.1 50000 typ host",
      sdpMid: "0",
    },
    { candidate: "candidate:1 1 udp 123 192.0.2.1 50000 typ host" },
    { candidate: "", patientId: 7 },
    { candidate: "", sdpMLineIndex: 2 },
    { candidate: "", usernameFragment: "PRIVATE value" },
    {
      candidate: "candidate:1 1 udp 123 192.0.2.1 50000 typ host\n",
      sdpMid: "0",
    },
  ])
    rejected("ice", JSON.stringify(value));
  rejected("ice", "[]");
  rejected("ice", "null");
  rejected("ice", "not-json");
});
