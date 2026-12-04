export function listedWithdrawalRevision(state: unknown): number;
export function postWithdrawalsCover(context: unknown, receipt: unknown): boolean;
export function recordWithdrawalsCover(context: unknown, receipt: unknown): boolean;
declare const listedWithdrawal: {
  listedWithdrawalRevision: typeof listedWithdrawalRevision;
  postWithdrawalsCover: typeof postWithdrawalsCover;
  recordWithdrawalsCover: typeof recordWithdrawalsCover;
};
export default listedWithdrawal;
