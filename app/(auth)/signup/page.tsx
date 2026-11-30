import type { Metadata } from "next";
import { SignupForm } from "@/components/saas/signup-form";

export const metadata: Metadata = { title: "Start a free trial · Vigilo" };
export const dynamic = "force-dynamic";

// Terms and privacy are the operator's own documents, linked from env so
// Vigilo never ships invented legal text.
export default function SignupPage() {
  return <SignupForm termsUrl={process.env.TERMS_URL || null} privacyUrl={process.env.PRIVACY_URL || null} />;
}
