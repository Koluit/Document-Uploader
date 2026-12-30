import { Link } from "wouter";
import { motion } from "framer-motion";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import {
  ArrowLeft, Upload, Settings, FileText, Send,
  CheckCircle2, Shield, FolderUp, Info, AlertTriangle, ClipboardList
} from "lucide-react";

const steps = [
  {
    number: 1,
    title: "Sign In and Set Up Access",
    icon: Settings,
    color: "bg-blue-500",
    description: "Everyone signs in; an admin sets up the shared Workday connection once.",
    details: [
      "If an admin turns on two-step verification (**Admin → People**), add it under **Security** in your account settings, then sign out and sign in again",
      "Sign in with your work account. New accounts show **Access pending** until an admin grants access",
      "Admins give each person the **Uploader** or **Admin** role under **Admin → People**. The last admin cannot be removed",
      "An admin opens **Admin → Connection** and enters the **Tenant URL** (e.g., https://wd5-impl-services1.workday.com) and **Tenant Name**",
      "Choose **Username and password (ISU)** or **OAuth API Client**",
      "For ISU access, enter the **Username** and **Password**",
      "For OAuth, enter the API Client **Client ID**, **Client Secret**, and the **Refresh Token** generated for your ISU",
      "In Workday, use **Register API Client for Integrations**, then generate the token through **Manage Refresh Tokens for Integrations**",
      "Click **Save Settings**. Secrets are encrypted on the server and are never shown again; they can only be **replaced** or **deleted**",
      "Changing the tenant, authentication method, username or client ID requires entering the secret again",
      "**Document categories** managed by admins are shared by everyone",
    ],
    tip: "Uploaders do not need any Workday credentials. Admins can review connection changes, tests, access changes and uploads under Admin → History.",
  },
  {
    number: 2,
    title: "Upload Files (Upload Tab)",
    icon: FolderUp,
    color: "bg-emerald-500",
    description: "Add individual files or entire folders of documents to upload.",
    details: [
      "The **Upload** tab is the first tab and your starting point",
      "**Drag & drop** files directly into the upload zone, or use the buttons below it:",
      '  — **Select Files** to pick individual files from your computer',
      '  — **Select Folder** to upload an entire folder of files at once',
      "Each file is automatically **converted to base64Binary** format as required by Workday",
      "Watch the status badges — files show **pending** → **converting** → **ready**",
      "**Worker ID is auto-detected** from the filename: the part before the first underscore (e.g., **12345**_document.pdf → Worker ID: 12345)",
    ],
    tip: "Name your files with the Worker ID first, followed by an underscore (e.g., 12345_offer_letter.pdf) to save time during review. You can always edit the Worker ID in the next step.",
  },
  {
    number: 3,
    title: "Review & Configure Each File (Review Tab)",
    icon: ClipboardList,
    color: "bg-violet-500",
    description: "Assign document categories and comments individually or in bulk before uploading.",
    details: [
      "Once files are ready, click **Review Files** to go to the Review tab",
      "Each file appears in a table with editable columns for **Worker ID**, **ID Type**, **Category**, and **Comment**",
      "Worker IDs are **pre-filled** from the filename — edit them if needed",
      "Use the **Bulk Actions** panel at the top to apply a Document Category or Comment to all selected files at once",
      "Use the **checkboxes** to select/deselect files — only selected files will be uploaded",
      "You can set different categories and comments for each file individually in the table",
      "The **Select All** checkbox in the table header toggles all files",
    ],
    tip: "If all your documents are the same type (e.g., all Pay Stubs), use the bulk category action to set them all at once. For mixed document types, set each one individually.",
  },
  {
    number: 4,
    title: "Upload Documents to Workday",
    icon: Send,
    color: "bg-primary",
    description: "Submit your configured documents to worker profiles in Workday.",
    details: [
      "Verify all selected files have a **Worker ID** and **Document Category** assigned",
      "Click the **Upload to Workday** button at the bottom of the Review tab",
      "Each document is sent as a separate **Put_Worker_Document_Request** SOAP API call",
      "The file content is included as **base64Binary** in the request",
      "Each file can go to a **different worker** with a **different category** — the tool handles this automatically",
      "When complete, you're automatically taken to the **Results** tab",
    ],
    tip: "Each file is uploaded independently, so if one fails, the others can still succeed. Files without a Worker ID or Category will be blocked from upload.",
  },
  {
    number: 5,
    title: "Review Upload Results",
    icon: CheckCircle2,
    color: "bg-green-500",
    description: "Check the outcome of each document upload.",
    details: [
      "The **Results** tab shows a summary with total files, successes, and failures",
      "Each file shows its individual result with a success or error indicator",
      "For failed files, the error message from Workday is displayed",
      "Common errors include: invalid Worker ID, insufficient permissions, or file size limits",
      "Click **Start New Upload** to begin a fresh upload session",
    ],
    tip: "After successful upload, verify the documents appear in the worker's profile in Workday by navigating to the worker's Documents tab.",
  },
];

export default function Guide() {
  return (
    <div className="min-h-screen bg-background">
      <header className="border-b border-border bg-card/50 backdrop-blur-sm sticky top-0 z-50">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex items-center justify-between h-16">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-lg bg-primary flex items-center justify-center">
                <Upload className="w-5 h-5 text-primary-foreground" />
              </div>
              <h1 className="text-lg font-semibold tracking-tight">User Guide</h1>
            </div>
            <Link href="/">
              <Button variant="outline" size="sm" className="gap-2" data-testid="link-back-home">
                <ArrowLeft className="w-4 h-4" />
                Back to App
              </Button>
            </Link>
          </div>
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.3 }}
          className="space-y-8"
        >
          <div className="text-center max-w-2xl mx-auto">
            <h2 className="text-2xl sm:text-3xl font-bold tracking-tight mb-3" data-testid="text-guide-title">
              How to Upload Documents to Workday
            </h2>
            <p className="text-muted-foreground">
              Follow these steps to bulk upload documents into worker profiles using the Workday Staffing API.
            </p>
          </div>

          <Card className="border border-amber-200 dark:border-amber-800 bg-amber-50/50 dark:bg-amber-900/10">
            <CardContent className="pt-6">
              <div className="flex items-start gap-3">
                <Shield className="w-5 h-5 text-amber-600 dark:text-amber-400 mt-0.5 shrink-0" />
                <div>
                  <p className="text-sm font-semibold text-amber-800 dark:text-amber-300">Before You Begin</p>
                  <ul className="text-sm text-amber-700 dark:text-amber-400 mt-2 space-y-1.5 list-disc pl-4">
                    <li>You need an <strong>Integration System User (ISU)</strong> in Workday with permissions for the Staffing domain</li>
                    <li>The ISU must have access to the <strong>Put_Worker_Document</strong> web service operation</li>
                    <li>Name your files with the Worker ID first, followed by an underscore (e.g., <strong>12345_offer_letter.pdf</strong>)</li>
                    <li>Have your Workday tenant URL and tenant name ready</li>
                    <li>Know the Document Category you want to assign to the uploaded files</li>
                  </ul>
                </div>
              </div>
            </CardContent>
          </Card>

          <div className="space-y-6">
            {steps.map((step, index) => (
              <motion.div
                key={step.number}
                initial={{ opacity: 0, x: -20 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ duration: 0.3, delay: index * 0.08 }}
              >
                <Card className="border border-card-border overflow-hidden">
                  <CardHeader className="pb-3">
                    <div className="flex items-start gap-4">
                      <div className={`w-10 h-10 rounded-xl ${step.color} flex items-center justify-center shrink-0`}>
                        <step.icon className="w-5 h-5 text-white" />
                      </div>
                      <div className="flex-1">
                        <div className="flex items-center gap-2 mb-1">
                          <Badge variant="secondary" className="text-xs font-mono">
                            Step {step.number}
                          </Badge>
                        </div>
                        <CardTitle className="text-lg">{step.title}</CardTitle>
                        <p className="text-sm text-muted-foreground mt-1">
                          {step.description}
                        </p>
                      </div>
                    </div>
                  </CardHeader>
                  <Separator />
                  <CardContent className="pt-4">
                    <ul className="space-y-2.5">
                      {step.details.map((detail, di) => (
                        <li key={di} className="flex items-start gap-2.5 text-sm">
                          <CheckCircle2 className="w-4 h-4 text-primary mt-0.5 shrink-0" />
                          <span dangerouslySetInnerHTML={{ __html: detail.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>') }} />
                        </li>
                      ))}
                    </ul>
                    {step.tip && (
                      <div className="mt-4 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg p-3 flex items-start gap-2.5">
                        <Info className="w-4 h-4 text-blue-600 dark:text-blue-400 mt-0.5 shrink-0" />
                        <p className="text-xs text-blue-700 dark:text-blue-400">{step.tip}</p>
                      </div>
                    )}
                  </CardContent>
                </Card>
              </motion.div>
            ))}
          </div>

          <Card className="border border-card-border">
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-500" />
                Troubleshooting Common Issues
              </CardTitle>
            </CardHeader>
            <Separator />
            <CardContent className="pt-4">
              <div className="space-y-4">
                <div>
                  <p className="text-sm font-semibold">Authentication Error (401)</p>
                  <p className="text-sm text-muted-foreground mt-0.5">
                    Ask an admin to check the saved connection and replace the password, client secret or refresh token if needed. Ensure the account is not locked or expired in Workday.
                  </p>
                </div>
                <Separator />
                <div>
                  <p className="text-sm font-semibold">Authorization Error (403)</p>
                  <p className="text-sm text-muted-foreground mt-0.5">
                    Your ISU may not have the required domain security permissions. Check that it has access to the Staffing domain and the Put_Worker_Document operation.
                  </p>
                </div>
                <Separator />
                <div>
                  <p className="text-sm font-semibold">Worker Not Found</p>
                  <p className="text-sm text-muted-foreground mt-0.5">
                    Double-check the Worker ID and Worker ID Type in the Review table. Ensure the worker is active and the ID matches the type selected.
                  </p>
                </div>
                <Separator />
                <div>
                  <p className="text-sm font-semibold">File Too Large</p>
                  <p className="text-sm text-muted-foreground mt-0.5">
                    Each file can be up to 30 MB here, and Workday has its own limits on document size. Consider compressing large files before upload or splitting them into smaller documents.
                  </p>
                </div>
                <Separator />
                <div>
                  <p className="text-sm font-semibold">Invalid Document Category</p>
                  <p className="text-sm text-muted-foreground mt-0.5">
                    The document category ID must exist in your Workday tenant. Contact your Workday administrator if you need custom categories.
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>

          <div className="text-center pt-4">
            <Link href="/">
              <Button size="lg" className="gap-2" data-testid="button-start-uploading">
                <Upload className="w-4 h-4" />
                Start Uploading Documents
              </Button>
            </Link>
          </div>
        </motion.div>
      </main>
    </div>
  );
}
