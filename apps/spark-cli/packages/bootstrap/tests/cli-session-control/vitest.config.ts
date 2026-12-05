// Verifies this adapter standalone; loads neither the root app setup nor the CLI aggregate build.
export default {
  test: {
    environment: "node",
    setupFiles: [],
    include: [
      "tests/cli-session-control/**/*.test.ts",
      "src/cli-session-control/contract.test.ts",
      "tests/session-control/standalone-bootstrap.test.ts",
    ],
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
};
