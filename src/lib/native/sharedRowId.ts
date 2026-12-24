/** The Verlauf row a share from another app becomes (useSharedIn). The same one every time, so a share
 *  that is still in the phone's box although its row is written is not offered again. */
export const sharedRowId = (share: string) => `e${share}-j`
