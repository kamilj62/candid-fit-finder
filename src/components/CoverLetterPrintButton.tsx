import { Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { openCoverLetterPrintView } from "@/lib/cover-letter-print";

export function CoverLetterPrintButton({ draft, compact = false }: { draft: string; compact?: boolean }) {
  const { toast } = useToast();

  function openPreview() {
    if (!openCoverLetterPrintView(draft)) {
      toast({
        variant: "destructive",
        title: "Could not open print preview",
        description: "Allow pop-ups for this site, then try again.",
      });
    }
  }

  return (
    <Button type="button" size="sm" variant={compact ? "ghost" : "outline"}
      className={compact ? "h-6 px-2" : undefined} onClick={openPreview}>
      <Printer className="size-3" />
      Print cover letter
    </Button>
  );
}
