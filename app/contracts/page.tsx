import { ContractsModes } from "@/components/contracts/contracts-modes";
import { blockOrdersReviewOnly } from "@/lib/access";

// Contracts is the one page every signed-in user may use, and every user gets
// the full mode chooser (Normal, Mr. Fahmy, Cosmo).
export default async function Page() {
  await blockOrdersReviewOnly();
  return (
    <main className="mx-auto w-full max-w-[120rem] p-6 pb-64">
      <ContractsModes />
    </main>
  );
}
