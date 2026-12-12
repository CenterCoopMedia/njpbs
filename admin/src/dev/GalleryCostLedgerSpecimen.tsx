import { CostLedgerSurface, type CostLedgerView } from "../routes/CostLedgerRoute";
import costLedgerStyles from "../routes/CostLedgerRoute.css?inline";
import { base } from "./cost-ledger-fixture";

export function CostLedgerGallery({ loading = false }: { loading?: boolean }) {
  const load = loading ? () => new Promise<CostLedgerView>(() => {}) : async () => base;

  return (
    <>
      <style>{costLedgerStyles}</style>
      <CostLedgerSurface load={load} mutate={async () => ({ success: true })} />
    </>
  );
}
