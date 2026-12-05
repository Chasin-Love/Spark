// The control message protocol between scheduler(utilityProcess) and main. Both ends are Electron-side, over parentPort.postMessage.
// Unlike the host<->main CronRun/CronRunResult (see @spark/shared channels + validation):
// this layer is a private channel between main and the "resident cron scheduler process"; main translates dispatch requests into CronRun and forwards to the host.
export {};
//# sourceMappingURL=schedulerProtocol.js.map