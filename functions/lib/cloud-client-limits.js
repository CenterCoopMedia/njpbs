"use strict";

// The AWS SDK waits for ever by default. Build every AWS and R2 client from
// cloudClientConfig, so a call that never answers fails and can be tried again.
// These limits end a hang. They must never end a call that is still working, so
// the default measures silence on the connection, not the length of a transfer.

// The private video copies run in production with a 30 s limit on whole calls,
// including 64 MiB parts. 30 s of silence is looser than that.
const SILENCE_MS = 30_000;
// S3 can be silent while it copies or joins a large object. A clip copy already
// has 100 s for the whole operation.
const SERVER_COPY_SILENCE_MS = 100_000;
// The slowest limit that a working client in this package already used.
const CONNECTION_MS = 5_000;

// `streamsReads` is for a client whose reader can pause the response, for example
// while it uploads the previous part. Its limit ends when the headers arrive,
// because a paused read is silent and still working.
function cloudClientConfig(config, { serverCopy = false, streamsReads = false } = {}) {
  return {
    ...config,
    requestHandler: {
      connectionTimeout: CONNECTION_MS,
      ...(streamsReads
        ? { requestTimeout: SILENCE_MS, throwOnRequestTimeout: true }
        : { socketTimeout: serverCopy ? SERVER_COPY_SILENCE_MS : SILENCE_MS }),
    },
  };
}

// In December 2026 a connection to AWS STS took 6.4 minutes to fail. A new
// connection usually works, so a stuck one ends at 3 s, the limit the private
// video clients use, and the SDK opens another.
const SIGN_IN_CLIENT_CONFIG = Object.freeze({
  maxAttempts: 3,
  // 5 s of silence closes the socket, also when a response stalls after its headers.
  requestHandler: {
    connectionTimeout: 3_000,
    socketTimeout: 5_000,
    requestTimeout: 10_000,
    throwOnRequestTimeout: true,
  },
});
// This ends all attempts together. On production a whole upload resume call,
// sign-in included, took 0.3 to 6 s. With the 5 s Google token read, the total
// stays below the shortest timeout (30 s) of the functions that sign in to AWS.
const SIGN_IN_MS = 21_000;

/** Rejects when shared work with no limit of its own does not settle in time. */
function withinLimit(work, limitMs, message) {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error(message), { name: "TimeoutError" })), limitMs);
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

module.exports = { SIGN_IN_CLIENT_CONFIG, SIGN_IN_MS, cloudClientConfig, withinLimit };
