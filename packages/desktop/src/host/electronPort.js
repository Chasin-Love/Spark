/**
 * Adapt Electron MessagePortMain to the RPC layer's MessagePortLike interface.
 *
 * Electron's MessagePortMain uses the Node EventEmitter style (.on/.off),
 * while MessagePortLike uses the Web standard style (addEventListener/removeEventListener).
 * This adapter bridges the difference so MessagePortProtocol can be used directly in a utilityProcess.
 */
export function wrapElectronPort(port) {
    return {
        addEventListener(_type, listener) {
            // MessagePortMain's message event already has the { data } shape; forward it directly
            port.on("message", listener);
        },
        removeEventListener(_type, listener) {
            port.off("message", listener);
        },
        postMessage(data) {
            port.postMessage(data);
        },
        start() {
            port.start();
        },
        close() {
            port.close();
        },
    };
}
//# sourceMappingURL=electronPort.js.map