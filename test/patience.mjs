// How much longer the tests wait before a step counts as failed. On a PC that is busy with other work every program starts
// late: MADANG_TEST_PATIENCE=4 npm test. It changes no value a test is about, only how long the test waits for it.
export const PATIENCE = Math.max(1, Number(process.env.MADANG_TEST_PATIENCE) || 1);
