import { PatrolWizard } from "@/components/patrols/wizard";

export default function EditPatrolPage({ params }: { params: { id: string } }) {
  return <PatrolWizard runId={params.id} />;
}
