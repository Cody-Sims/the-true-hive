import type { PoolClient } from "pg";
import type { LongevityBucket, WashMethod } from "../../domain/sampling.ts";
import {
  formatSoapVariant,
  WASH_LABELS,
} from "../../domain/soap-feedback-labels.ts";

export interface SoapComparisonBucket extends LongevityBucket {
  meanComfortScore: number;
  meanLatherScore: number;
  meanScentScore: number;
}

export async function querySoapComparisons(
  client: PoolClient,
): Promise<SoapComparisonBucket[]> {
  const { rows } = await client.query<
    Omit<SoapComparisonBucket, "groupKey"> & {
      productTitle: string;
      productKey: string;
      variantLabel: string | null;
      scent: string | null;
      sku: string | null;
      washMethod: WashMethod;
      ambiguousLabel: boolean;
    }
  >(
    `SELECT
       p.title AS "productTitle",
       sf.product_key AS "productKey",
       v.label AS "variantLabel",
       v.scent,
       v.sku,
       sf.wash_method AS "washMethod",
       COUNT(*) OVER (PARTITION BY p.title, v.scent, v.label, sf.wash_method) > 1 AS "ambiguousLabel",
       COUNT(*)::int AS count,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY sf.days_lasted) AS "medianDaysLasted",
       ROUND(AVG(sf.days_lasted), 2)::double precision AS "meanDaysLasted",
       percentile_cont(0.5) WITHIN GROUP (ORDER BY sf.washes_lasted) AS "medianWashesLasted",
       ROUND(AVG(sf.washes_lasted), 2)::double precision AS "meanWashesLasted",
       ROUND(AVG(sf.comfort_score), 2)::double precision AS "meanComfortScore",
       ROUND(AVG(sf.lather_score), 2)::double precision AS "meanLatherScore",
       ROUND(AVG(sf.scent_score), 2)::double precision AS "meanScentScore",
       ROUND(AVG(sf.overall_score), 2)::double precision AS "meanOverallScore"
     FROM sample_feedback sf
     JOIN products p ON p.product_key = sf.product_key
     LEFT JOIN product_variants v ON v.variant_key = sf.variant_key
     WHERE p.category = 'soap'
     GROUP BY sf.product_key, sf.variant_key, sf.wash_method, p.title, v.scent, v.label, v.sku
     ORDER BY p.title, v.scent NULLS FIRST, v.label NULLS LAST, sf.wash_method, sf.product_key, sf.variant_key`,
  );
  return rows.map(
    ({
      productTitle,
      productKey,
      variantLabel,
      scent,
      sku,
      washMethod,
      ambiguousLabel,
      ...metrics
    }) => {
      const format =
        variantLabel === null
          ? "Scent and format not specified"
          : formatSoapVariant(variantLabel, scent);
      const identifier = ambiguousLabel ? ` (${sku ?? productKey})` : "";
      return {
        groupKey: `${productTitle} · ${format}${identifier} · ${WASH_LABELS[washMethod]}`,
        ...metrics,
      };
    },
  );
}
