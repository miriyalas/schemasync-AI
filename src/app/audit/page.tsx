import type { Metadata } from "next";
import { AuditWorkspace } from "@/components/audit/AuditWorkspace";

export const metadata: Metadata = { title: "Audit History · SchemaSync AI" };

export default function AuditPage() {
  return <AuditWorkspace />;
}
