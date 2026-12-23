// The official NJ PBS lockup, shared by the signed-out auth screens and signed-in shell.
export function BrandLockup() {
  return (
    <div className="brand-lockup" role="group" aria-label="Boardwalk">
      {/* The SVG's proportions at the default CSS width, so the lockup has its height before the file arrives. */}
      <img className="brand-image" src="/brand/njpbs-horizontal-white.svg" alt="NJ PBS" width={124} height={34} />
      <span className="brand-product">Boardwalk</span>
      {import.meta.env.VITE_CMS_DEPLOYMENT_ENVIRONMENT === "development" && (
        <span className="brand-environment">
          Development<span className="sr-only"> environment</span>
        </span>
      )}
    </div>
  );
}
