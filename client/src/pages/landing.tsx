import { Upload } from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";

export default function Landing() {
  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-background px-4">
      <div className="max-w-md text-center space-y-4">
        <div className="w-14 h-14 mx-auto rounded-2xl bg-primary flex items-center justify-center">
          <Upload className="w-7 h-7 text-primary-foreground" />
        </div>
        <h1 className="text-2xl font-bold tracking-tight">Document Uploader</h1>
        <p className="text-muted-foreground">
          Bulk upload employee documents to worker profiles in Workday. Sign in with your work account to continue.
        </p>
        <div className="flex justify-center gap-3">
          <Link href="/sign-in">
            <Button data-testid="button-sign-in">Sign in</Button>
          </Link>
          <Link href="/sign-up">
            <Button variant="outline" data-testid="button-sign-up">Request access</Button>
          </Link>
        </div>
      </div>
    </div>
  );
}
