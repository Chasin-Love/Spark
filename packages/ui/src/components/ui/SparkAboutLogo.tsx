import sparkLogoUrl from "@/assets/spark/spark-logo.png";
import { cn } from "@/components/lib/utils.js";
import { PRODUCT_NAME } from "@/branding/productName.js";

export function SparkAboutLogo({ className }: { className?: string }) {
  // Spark logo v12 (private use only, see assets/spark/NOTICE.txt).
  return (
    <img
      src={sparkLogoUrl}
      alt=""
      aria-hidden="true"
      draggable={false}
      className={cn("shrink-0 select-none", className)}
    />
  );
}

export function SparkWordmarkLogo({ className }: { className?: string }) {
  return (
    <svg
      width="244"
      height="54"
      viewBox="0 0 244 54"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={cn("shrink-0 text-current", className)}
      aria-hidden="true"
      focusable="false"
    >
      <text
        x="0"
        y="42"
        fill="currentColor"
        fontSize="44"
        fontWeight="700"
        fontFamily="ui-sans-serif, system-ui, sans-serif"
      >
        {PRODUCT_NAME}
      </text>
    </svg>
  );
}
