// Deterministic skill grouping for the resume's Skills section (DESIGN.md "Polish").
// Unknown skills go to "Other"; groups keep the model's relevance order inside each group.

const GROUPS = [
  ["Languages", "go golang python java javascript typescript c c++ c# rust ruby php kotlin swift scala r sql bash shell perl elixir haskell lua dart objective-c matlab html css"],
  ["Frameworks", "react next.js nextjs vue angular svelte node node.js nodejs express nestjs django flask fastapi spring spring boot rails laravel .net asp.net graphql grpc rest restful tailwind jquery redux pytorch tensorflow keras scikit-learn pandas numpy spark pyspark hadoop flutter react native junit pytest jest"],
  ["Data", "postgresql postgres mysql sqlite mongodb redis cassandra dynamodb elasticsearch opensearch kafka rabbitmq kinesis snowflake bigquery redshift airflow dbt etl data warehouse clickhouse neo4j tableau looker power bi"],
  ["Cloud & DevOps", "aws gcp azure cloudflare docker kubernetes k8s terraform ansible helm jenkins github actions gitlab ci ci/cd linux nginx prometheus grafana datadog lambda ec2 s3 ecs eks serverless observability sre"],
  ["Tools", "git jira figma postman vim webpack vite"],
];

const LOOKUP = new Map();
for (const [group, words] of GROUPS) {
  // Multi-word entries first so "spring boot" wins over "spring".
  for (const w of words.split(" ")) LOOKUP.set(w, group);
}
for (const multi of ["rest api", "rest apis", "spring boot", "react native", "github actions", "gitlab ci", "data warehouse", "power bi"]) {
  const g = GROUPS.find(([, words]) => words.includes(multi)) ?? (multi.startsWith("rest") ? GROUPS[1] : null);
  if (g) LOOKUP.set(multi, g[0]);
}

export function skillGroup(skill) {
  const k = String(skill).trim().toLowerCase();
  return LOOKUP.get(k) ?? LOOKUP.get(k.replace(/\s*\(.*\)$/, "")) ?? "Other";
}

/** [[group, skills[]], ...] in a fixed group order; a flat single group when grouping wouldn't help. */
export function groupSkills(skills) {
  const by = new Map();
  for (const s of skills) {
    const g = skillGroup(s);
    if (!by.has(g)) by.set(g, []);
    by.get(g).push(s);
  }
  const order = [...GROUPS.map(([g]) => g), "Other"];
  const groups = order.filter((g) => by.has(g)).map((g) => [g, by.get(g)]);
  if (skills.length < 6 || groups.length < 2) return [["", [...skills]]];
  return groups;
}
