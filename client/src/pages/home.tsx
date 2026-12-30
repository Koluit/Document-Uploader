import { useState, useCallback } from "react";
import { useQuery } from "@tanstack/react-query";
import { motion, AnimatePresence } from "framer-motion";
import { Link } from "wouter";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import {
  Upload, FileText, Trash2, CheckCircle2, XCircle, Loader2,
  Settings, FolderUp, File, Info, Send, BookOpen, ArrowRight,
  ClipboardList, Eye
} from "lucide-react";
import { MAX_UPLOAD_BYTES, type FileUploadItem, type UploadResponse, type CategoryMapping } from "@shared/schema";
import { uploadInBatches } from "@/lib/upload";
import { buildCategoryIdTypeLookup, getActiveCategories } from "@/lib/config";
import { queryClient } from "@/lib/queryClient";
import { UserMenu } from "@/components/user-menu";
import { useCurrentUser } from "@/hooks/use-current-user";

function formatFileSize(bytes: number): string {
  if (bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + " " + sizes[i];
}

function parseWorkerIdFromFilename(filename: string): string {
  const nameWithoutExt = filename.replace(/\.[^/.]+$/, "");
  const parts = nameWithoutExt.split("_");
  return parts[0] || "";
}

function getStatusColor(status: FileUploadItem["status"]): string {
  switch (status) {
    case "pending": return "bg-muted text-muted-foreground";
    case "converting": return "bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400";
    case "ready": return "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400";
    case "uploading": return "bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400";
    case "success": return "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400";
    case "error": return "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400";
  }
}

function getStatusIcon(status: FileUploadItem["status"]) {
  switch (status) {
    case "pending": return <File className="w-4 h-4" />;
    case "converting": return <Loader2 className="w-4 h-4 animate-spin" />;
    case "ready": return <CheckCircle2 className="w-4 h-4" />;
    case "uploading": return <Loader2 className="w-4 h-4 animate-spin" />;
    case "success": return <CheckCircle2 className="w-4 h-4" />;
    case "error": return <XCircle className="w-4 h-4" />;
  }
}

const WORKER_ID_TYPES = [
  { value: "Employee_ID", label: "Employee ID" },
  { value: "Contingent_Worker_ID", label: "Contingent Worker ID" },
  { value: "WID", label: "Workday ID (WID)" },
];


interface FileReviewItem extends FileUploadItem {
  workerId: string;
  workerIdType: string;
  documentCategoryId: string;
  documentCategoryIdType: string;
  comment: string;
  selected: boolean;
}

export default function Home() {
  const { toast } = useToast();
  const [activeTab, setActiveTab] = useState("upload");
  const [files, setFiles] = useState<FileUploadItem[]>([]);
  const [reviewFiles, setReviewFiles] = useState<FileReviewItem[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadResults, setUploadResults] = useState<UploadResponse | null>(null);

  const { data: currentUser } = useCurrentUser();
  const isAdmin = currentUser?.role === "admin";

  const { data: connectionStatus } = useQuery<{ configured: boolean }>({
    queryKey: ["/api/connection/status"],
    refetchOnWindowFocus: true,
  });
  const configValid = connectionStatus?.configured ?? false;
  const configMissing = connectionStatus?.configured === false;

  const { data: categoryData } = useQuery<{ categories: CategoryMapping[] }>({
    queryKey: ["/api/categories"],
    refetchOnWindowFocus: true,
  });
  const categories = categoryData?.categories ?? [];
  const activeCategories = getActiveCategories(categories);
  const categoryIdTypeLookup = buildCategoryIdTypeLookup(categories);

  const [bulkCategory, setBulkCategory] = useState("");
  const [bulkComment, setBulkComment] = useState("");

  const readFileAsBase64 = (file: globalThis.File): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = reader.result as string;
        const base64 = result.split(",")[1];
        resolve(base64);
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  };

  const addFiles = useCallback(async (newFiles: globalThis.File[]) => {
    const items: FileUploadItem[] = newFiles.map((f) => ({
      id: crypto.randomUUID(),
      name: f.name,
      size: f.size,
      type: f.type || "application/octet-stream",
      status: "pending" as const,
    }));

    setFiles((prev) => [...prev, ...items]);

    for (let i = 0; i < newFiles.length; i++) {
      const file = newFiles[i];
      const id = items[i].id;

      if (file.size > MAX_UPLOAD_BYTES) {
        const errorMessage = `Larger than the ${formatFileSize(MAX_UPLOAD_BYTES)} upload limit`;
        setFiles((prev) => prev.map((f) => (f.id === id ? { ...f, status: "error", errorMessage } : f)));
        continue;
      }

      setFiles((prev) =>
        prev.map((f) => (f.id === id ? { ...f, status: "converting" } : f))
      );

      try {
        const base64Data = await readFileAsBase64(file);
        setFiles((prev) =>
          prev.map((f) =>
            f.id === id ? { ...f, status: "ready", base64Data } : f
          )
        );
      } catch {
        setFiles((prev) =>
          prev.map((f) =>
            f.id === id
              ? { ...f, status: "error", errorMessage: "Failed to convert file" }
              : f
          )
        );
      }
    }
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setIsDragging(false);
      const droppedFiles = Array.from(e.dataTransfer.files);
      if (droppedFiles.length > 0) addFiles(droppedFiles);
    },
    [addFiles]
  );

  const handleFileInput = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const selected = e.target.files ? Array.from(e.target.files) : [];
      if (selected.length > 0) addFiles(selected);
      e.target.value = "";
    },
    [addFiles]
  );

  const removeFile = (id: string) => {
    setFiles((prev) => prev.filter((f) => f.id !== id));
  };

  const clearAll = () => {
    setFiles([]);
    setReviewFiles([]);
    setUploadResults(null);
  };

  const readyFiles = files.filter((f) => f.status === "ready");
  const allReady = files.length > 0 && files.every((f) => f.status === "ready" || f.status === "success" || f.status === "error");

  const proceedToReview = () => {
    const existingIds = new Set(reviewFiles.map((f) => f.id));
    const newItems: FileReviewItem[] = readyFiles
      .filter((f) => !existingIds.has(f.id))
      .map((f) => ({
        ...f,
        workerId: parseWorkerIdFromFilename(f.name),
        workerIdType: "Employee_ID",
        documentCategoryId: "",
        documentCategoryIdType: "Document_Category_ID",
        comment: "",
        selected: true,
      }));
    setReviewFiles((prev) => [...prev.filter((f) => f.status !== "success"), ...newItems]);
    setActiveTab("review");
  };

  const updateReviewFile = (id: string, updates: Partial<FileReviewItem>) => {
    setReviewFiles((prev) =>
      prev.map((f) => (f.id === id ? { ...f, ...updates } : f))
    );
  };

  const toggleSelectAll = (checked: boolean) => {
    setReviewFiles((prev) => prev.map((f) => ({ ...f, selected: checked })));
  };

  const applyBulkCategory = () => {
    if (!bulkCategory) return;
    setReviewFiles((prev) =>
      prev.map((f) => (f.selected ? { ...f, documentCategoryId: bulkCategory, documentCategoryIdType: categoryIdTypeLookup[bulkCategory] || "Document_Category_ID" } : f))
    );
    toast({ title: "Category Applied", description: `Applied to ${reviewFiles.filter(f => f.selected).length} selected file(s).` });
  };

  const applyBulkComment = () => {
    setReviewFiles((prev) =>
      prev.map((f) => (f.selected ? { ...f, comment: bulkComment } : f))
    );
    toast({ title: "Comment Applied", description: `Applied to ${reviewFiles.filter(f => f.selected).length} selected file(s).` });
  };

  const selectedReviewFiles = reviewFiles.filter((f) => f.selected);
  const allHaveCategory = selectedReviewFiles.every((f) => f.documentCategoryId.length > 0);
  const allHaveWorkerId = selectedReviewFiles.every((f) => f.workerId.length > 0);
  const canUpload = configValid && selectedReviewFiles.length > 0 && allHaveCategory && allHaveWorkerId;

  const handleUpload = async () => {
    if (!configValid) {
      toast({ title: "Connection not set up", description: "An admin needs to save the Workday connection first.", variant: "destructive" });
      return;
    }
    if (selectedReviewFiles.length === 0) {
      toast({ title: "No files selected", description: "Please select files to upload.", variant: "destructive" });
      return;
    }
    if (!allHaveCategory) {
      toast({ title: "Missing categories", description: "Please assign a document category to all selected files.", variant: "destructive" });
      return;
    }
    if (!allHaveWorkerId) {
      toast({ title: "Missing Worker IDs", description: "Please fill in Worker ID for all selected files.", variant: "destructive" });
      return;
    }

    setIsUploading(true);
    setUploadResults(null);

    setReviewFiles((prev) =>
      prev.map((f) => (f.selected ? { ...f, status: "uploading" } : f))
    );

    try {
      const data = await uploadInBatches(selectedReviewFiles, (f) => ({
        filename: f.name,
        contentType: f.type,
        base64Data: f.base64Data!,
        workerId: f.workerId,
        workerIdType: f.workerIdType,
        documentCategoryId: f.documentCategoryId,
        documentCategoryIdType: f.documentCategoryIdType,
        comment: f.comment,
      }));
      setUploadResults(data);

      const uploadingIds = selectedReviewFiles.map((f) => f.id);
      const statusUpdates: Record<string, { status: FileUploadItem["status"]; errorMessage?: string }> = {};
      uploadingIds.forEach((id, idx) => {
        if (data.results[idx]) {
          const result = data.results[idx];
          statusUpdates[id] = {
            status: result.success ? "success" : "error",
            errorMessage: result.success ? undefined : result.message,
          };
        }
      });

      setReviewFiles((prev) =>
        prev.map((f) => statusUpdates[f.id] ? { ...f, ...statusUpdates[f.id] } : f)
      );

      setFiles((prev) =>
        prev.map((f) => statusUpdates[f.id] ? { ...f, ...statusUpdates[f.id] } : f)
      );

      setActiveTab("results");

      if (data.totalFailed === 0) {
        toast({ title: "Upload Complete", description: `Successfully uploaded ${data.totalSuccess} document(s) to Workday.` });
      } else {
        toast({
          title: "Upload Partially Complete",
          description: `${data.totalSuccess} succeeded, ${data.totalFailed} failed.`,
          variant: "destructive",
        });
      }
    } catch (err: any) {
      toast({ title: "Upload failed", description: err.message || "Network error", variant: "destructive" });
      setReviewFiles((prev) =>
        prev.map((f) =>
          f.status === "uploading"
            ? { ...f, status: "error", errorMessage: "Upload failed" }
            : f
        )
      );
    } finally {
      queryClient.invalidateQueries({ queryKey: ["/api/audit"] });
      queryClient.invalidateQueries({ queryKey: ["/api/connection/status"] });
      setIsUploading(false);
    }
  };

  const allSelected = reviewFiles.length > 0 && reviewFiles.every((f) => f.selected);
  const someSelected = reviewFiles.some((f) => f.selected) && !allSelected;

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b border-border bg-card/50 backdrop-blur-sm sticky top-0 z-50">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex items-center justify-between h-16">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-lg bg-primary flex items-center justify-center">
                <Upload className="w-5 h-5 text-primary-foreground" />
              </div>
              <div>
                <h1 className="text-lg font-semibold tracking-tight" data-testid="text-app-title">
                  Employee Document Uploader
                </h1>
                <p className="text-xs text-muted-foreground hidden sm:block">
                  Bulk upload documents to worker profiles
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              {isAdmin && (
                <Link href="/admin">
                  <Button variant="outline" size="sm" data-testid="link-admin" className="gap-2">
                    <Settings className="w-4 h-4" />
                    <span className="hidden sm:inline">Admin</span>
                  </Button>
                </Link>
              )}
              <Link href="/guide">
                <Button variant="outline" size="sm" data-testid="link-guide" className="gap-2">
                  <BookOpen className="w-4 h-4" />
                  <span className="hidden sm:inline">Guide</span>
                </Button>
              </Link>
              <UserMenu />
            </div>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-6">
          <TabsList className="grid w-full grid-cols-3 max-w-lg mx-auto" data-testid="tabs-main">
            <TabsTrigger value="upload" className="gap-2" data-testid="tab-upload">
              <FolderUp className="w-4 h-4" />
              <span className="hidden sm:inline">Upload</span>
            </TabsTrigger>
            <TabsTrigger value="review" className="gap-2" data-testid="tab-review" disabled={reviewFiles.length === 0 && readyFiles.length === 0}>
              <ClipboardList className="w-4 h-4" />
              <span className="hidden sm:inline">Review</span>
            </TabsTrigger>
            <TabsTrigger value="results" className="gap-2" data-testid="tab-results">
              <CheckCircle2 className="w-4 h-4" />
              <span className="hidden sm:inline">Results</span>
            </TabsTrigger>
          </TabsList>

          {/* UPLOAD TAB */}
          <TabsContent value="upload">
            <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3 }} className="space-y-6">
              {configMissing && (
                <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg p-4 flex items-start gap-3">
                  <Info className="w-5 h-5 text-amber-600 dark:text-amber-400 mt-0.5 shrink-0" />
                  <div>
                    <p className="text-sm font-medium text-amber-800 dark:text-amber-300">
                      Workday connection not set up
                    </p>
                    <p className="text-sm text-amber-700 dark:text-amber-400 mt-1">
                      {isAdmin ? "Save the shared Workday connection on the Admin page before uploading." : "Ask an administrator to set up the Workday connection before uploading."}
                    </p>
                    {isAdmin && (
                      <Link href="/admin">
                        <Button variant="outline" size="sm" className="mt-2" data-testid="button-go-to-admin">
                          Go to Admin
                        </Button>
                      </Link>
                    )}
                  </div>
                </div>
              )}

              <Card
                className={`border-2 border-dashed transition-all duration-200 ${
                  isDragging
                    ? "border-primary bg-primary/5 scale-[1.01]"
                    : "border-border hover:border-primary/50"
                }`}
                onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={handleDrop}
              >
                <CardContent className="flex flex-col items-center justify-center py-16 px-6">
                  <motion.div
                    animate={isDragging ? { scale: 1.1, y: -4 } : { scale: 1, y: 0 }}
                    className="w-16 h-16 rounded-2xl bg-primary/10 flex items-center justify-center mb-4"
                  >
                    <FolderUp className={`w-8 h-8 ${isDragging ? "text-primary" : "text-muted-foreground"}`} />
                  </motion.div>
                  <h3 className="text-lg font-semibold mb-1" data-testid="text-drop-zone">
                    {isDragging ? "Drop files here" : "Drag & drop files here"}
                  </h3>
                  <p className="text-sm text-muted-foreground mb-2">
                    or click below to browse. Supports any file type.
                  </p>
                  <p className="text-xs text-muted-foreground mb-4 max-w-md text-center">
                    Worker ID is auto-detected from the filename before the first underscore (e.g., <span className="font-mono font-medium text-foreground">12345</span>_document.pdf).
                  </p>
                  <div className="flex gap-3">
                    <label>
                      <input
                        type="file"
                        className="hidden"
                        multiple
                        onChange={handleFileInput}
                        data-testid="input-file-multiple"
                      />
                      <Button variant="outline" className="gap-2 cursor-pointer" asChild>
                        <span>
                          <Upload className="w-4 h-4" />
                          Select Files
                        </span>
                      </Button>
                    </label>
                    <label>
                      <input
                        type="file"
                        className="hidden"
                        // @ts-ignore
                        webkitdirectory=""
                        directory=""
                        multiple
                        onChange={handleFileInput}
                        data-testid="input-folder"
                      />
                      <Button variant="outline" className="gap-2 cursor-pointer" asChild>
                        <span>
                          <FolderUp className="w-4 h-4" />
                          Select Folder
                        </span>
                      </Button>
                    </label>
                  </div>
                </CardContent>
              </Card>

              {files.length > 0 && (
                <Card className="border border-card-border">
                  <CardHeader className="pb-3">
                    <div className="flex items-center justify-between">
                      <div>
                        <CardTitle className="text-base">
                          Files ({files.length})
                        </CardTitle>
                        <CardDescription>
                          {readyFiles.length} ready for review
                          {files.some((f) => f.status === "converting") && " · Converting..."}
                        </CardDescription>
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={clearAll}
                        className="gap-2 text-destructive hover:text-destructive"
                        data-testid="button-clear-all"
                      >
                        <Trash2 className="w-4 h-4" />
                        Clear All
                      </Button>
                    </div>
                  </CardHeader>
                  <Separator />
                  <ScrollArea className="max-h-[300px]">
                    <div className="divide-y divide-border">
                      <AnimatePresence>
                        {files.map((file) => (
                          <motion.div
                            key={file.id}
                            initial={{ opacity: 0, height: 0 }}
                            animate={{ opacity: 1, height: "auto" }}
                            exit={{ opacity: 0, height: 0 }}
                            className="px-4 py-3"
                          >
                            <div className="flex items-center gap-3">
                              <div className="w-10 h-10 rounded-lg bg-muted flex items-center justify-center shrink-0">
                                <FileText className="w-5 h-5 text-muted-foreground" />
                              </div>
                              <div className="flex-1 min-w-0">
                                <p className="text-sm font-medium truncate" data-testid={`text-filename-${file.id}`}>
                                  {file.name}
                                </p>
                                <div className="flex items-center gap-2 mt-0.5">
                                  <span className="text-xs text-muted-foreground">
                                    {formatFileSize(file.size)}
                                  </span>
                                  <span className="text-xs text-muted-foreground">·</span>
                                  <span className="text-xs text-muted-foreground font-mono">
                                    Worker ID: {parseWorkerIdFromFilename(file.name) || "—"}
                                  </span>
                                </div>
                                {file.errorMessage && (
                                  <p className="text-xs text-destructive mt-1">{file.errorMessage}</p>
                                )}
                              </div>
                              <Badge
                                variant="secondary"
                                className={`shrink-0 gap-1.5 ${getStatusColor(file.status)}`}
                                data-testid={`badge-status-${file.id}`}
                              >
                                {getStatusIcon(file.status)}
                                {file.status}
                              </Badge>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => removeFile(file.id)}
                                disabled={file.status === "uploading"}
                                className="shrink-0 text-muted-foreground hover:text-destructive"
                                data-testid={`button-remove-${file.id}`}
                              >
                                <Trash2 className="w-4 h-4" />
                              </Button>
                            </div>
                          </motion.div>
                        ))}
                      </AnimatePresence>
                    </div>
                  </ScrollArea>
                </Card>
              )}

              {readyFiles.length > 0 && allReady && (
                <div className="flex justify-end">
                  <Button
                    size="lg"
                    onClick={proceedToReview}
                    className="gap-2 min-w-[200px]"
                    data-testid="button-proceed-to-review"
                  >
                    <ClipboardList className="w-4 h-4" />
                    Review {readyFiles.length} File{readyFiles.length !== 1 ? "s" : ""}
                    <ArrowRight className="w-4 h-4" />
                  </Button>
                </div>
              )}
            </motion.div>
          </TabsContent>

          {/* REVIEW TAB */}
          <TabsContent value="review">
            <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3 }} className="space-y-6">
              {reviewFiles.length === 0 ? (
                <Card className="border border-card-border">
                  <CardContent className="flex flex-col items-center justify-center py-20">
                    <div className="w-16 h-16 rounded-2xl bg-muted flex items-center justify-center mb-4">
                      <ClipboardList className="w-8 h-8 text-muted-foreground" />
                    </div>
                    <h3 className="text-lg font-semibold mb-1">No files to review</h3>
                    <p className="text-sm text-muted-foreground mb-4">
                      Upload files first, then proceed to review.
                    </p>
                    <Button variant="outline" onClick={() => setActiveTab("upload")} data-testid="button-go-to-upload">
                      Go to Upload
                    </Button>
                  </CardContent>
                </Card>
              ) : (
                <>
                  <Card className="border border-card-border">
                    <CardHeader className="pb-3">
                      <CardTitle className="text-base flex items-center gap-2">
                        <Eye className="w-4 h-4 text-primary" />
                        Bulk Actions
                      </CardTitle>
                      <CardDescription>
                        Apply document category or comment to all selected files at once, or edit each file individually in the table below.
                      </CardDescription>
                    </CardHeader>
                    <Separator />
                    <CardContent className="pt-4">
                      <div className="grid gap-4 sm:grid-cols-2">
                        <div className="space-y-2">
                          <Label>Document Category (Bulk)</Label>
                          <div className="flex gap-2">
                            <Select value={bulkCategory} onValueChange={setBulkCategory}>
                              <SelectTrigger data-testid="select-bulk-category" className="flex-1">
                                <SelectValue placeholder="Select category..." />
                              </SelectTrigger>
                              <SelectContent>
                                {activeCategories.map((c) => (
                                  <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={applyBulkCategory}
                              disabled={!bulkCategory || selectedReviewFiles.length === 0}
                              data-testid="button-apply-bulk-category"
                              className="shrink-0"
                            >
                              Apply
                            </Button>
                          </div>
                          <p className="text-xs text-muted-foreground">
                            Applies to {selectedReviewFiles.length} selected file(s)
                          </p>
                        </div>
                        <div className="space-y-2">
                          <Label>Comment (Bulk)</Label>
                          <div className="flex gap-2">
                            <Input
                              placeholder="Enter comment..."
                              value={bulkComment}
                              onChange={(e) => setBulkComment(e.target.value)}
                              data-testid="input-bulk-comment"
                              className="flex-1"
                            />
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={applyBulkComment}
                              disabled={selectedReviewFiles.length === 0}
                              data-testid="button-apply-bulk-comment"
                              className="shrink-0"
                            >
                              Apply
                            </Button>
                          </div>
                          <p className="text-xs text-muted-foreground">
                            Applies to {selectedReviewFiles.length} selected file(s)
                          </p>
                        </div>
                      </div>
                    </CardContent>
                  </Card>

                  <Card className="border border-card-border">
                    <CardHeader className="pb-3">
                      <div className="flex items-center justify-between">
                        <div>
                          <CardTitle className="text-base">
                            File Details ({reviewFiles.length} file{reviewFiles.length !== 1 ? "s" : ""})
                          </CardTitle>
                          <CardDescription>
                            Worker ID is auto-parsed from the filename (before the first underscore). Edit any field as needed.
                          </CardDescription>
                        </div>
                        <Badge variant="secondary" className="text-xs">
                          {selectedReviewFiles.length} selected
                        </Badge>
                      </div>
                    </CardHeader>
                    <Separator />
                    <ScrollArea className="max-h-[500px]">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead className="w-[40px]">
                              <Checkbox
                                checked={allSelected}
                                onCheckedChange={(checked) => toggleSelectAll(!!checked)}
                                data-testid="checkbox-select-all"
                              />
                            </TableHead>
                            <TableHead className="min-w-[180px]">File</TableHead>
                            <TableHead className="min-w-[120px]">Worker ID</TableHead>
                            <TableHead className="min-w-[100px]">ID Type</TableHead>
                            <TableHead className="min-w-[160px]">Category</TableHead>
                            <TableHead className="min-w-[150px]">Comment</TableHead>
                            <TableHead className="w-[80px]">Status</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {reviewFiles.map((file) => (
                            <TableRow key={file.id} className={!file.selected ? "opacity-50" : ""}>
                              <TableCell>
                                <Checkbox
                                  checked={file.selected}
                                  onCheckedChange={(checked) =>
                                    updateReviewFile(file.id, { selected: !!checked })
                                  }
                                  data-testid={`checkbox-file-${file.id}`}
                                />
                              </TableCell>
                              <TableCell>
                                <div className="flex items-center gap-2">
                                  <FileText className="w-4 h-4 text-muted-foreground shrink-0" />
                                  <div className="min-w-0">
                                    <p className="text-sm font-medium truncate max-w-[200px]" title={file.name} data-testid={`text-review-filename-${file.id}`}>
                                      {file.name}
                                    </p>
                                    <p className="text-xs text-muted-foreground">
                                      {formatFileSize(file.size)}
                                    </p>
                                  </div>
                                </div>
                              </TableCell>
                              <TableCell>
                                <Input
                                  value={file.workerId}
                                  onChange={(e) =>
                                    updateReviewFile(file.id, { workerId: e.target.value })
                                  }
                                  className="h-8 text-sm w-full"
                                  placeholder="Worker ID"
                                  data-testid={`input-review-worker-id-${file.id}`}
                                />
                              </TableCell>
                              <TableCell>
                                <Select
                                  value={file.workerIdType}
                                  onValueChange={(v) =>
                                    updateReviewFile(file.id, { workerIdType: v })
                                  }
                                >
                                  <SelectTrigger className="h-8 text-sm" data-testid={`select-review-id-type-${file.id}`}>
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    {WORKER_ID_TYPES.map((t) => (
                                      <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              </TableCell>
                              <TableCell>
                                <Select
                                  value={file.documentCategoryId}
                                  onValueChange={(v) =>
                                    updateReviewFile(file.id, { documentCategoryId: v, documentCategoryIdType: categoryIdTypeLookup[v] || "Document_Category_ID" })
                                  }
                                >
                                  <SelectTrigger className="h-8 text-sm" data-testid={`select-review-category-${file.id}`}>
                                    <SelectValue placeholder="Select..." />
                                  </SelectTrigger>
                                  <SelectContent>
                                    {activeCategories.map((c) => (
                                      <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              </TableCell>
                              <TableCell>
                                <Input
                                  value={file.comment}
                                  onChange={(e) =>
                                    updateReviewFile(file.id, { comment: e.target.value })
                                  }
                                  className="h-8 text-sm w-full"
                                  placeholder="Optional comment"
                                  data-testid={`input-review-comment-${file.id}`}
                                />
                              </TableCell>
                              <TableCell>
                                <Badge
                                  variant="secondary"
                                  className={`gap-1 text-xs ${getStatusColor(file.status)}`}
                                  data-testid={`badge-review-status-${file.id}`}
                                >
                                  {getStatusIcon(file.status)}
                                  {file.status}
                                </Badge>
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </ScrollArea>
                  </Card>

                  {configMissing && (
                    <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg p-4 flex items-start gap-3">
                      <Info className="w-5 h-5 text-amber-600 dark:text-amber-400 mt-0.5 shrink-0" />
                      <div>
                        <p className="text-sm font-medium text-amber-800 dark:text-amber-300">
                          Workday connection not set up
                        </p>
                        <p className="text-sm text-amber-700 dark:text-amber-400 mt-1">
                          {isAdmin ? "Save the shared Workday connection on the Admin page before uploading." : "Ask an administrator to set up the Workday connection before uploading."}
                        </p>
                        {isAdmin && (
                          <Link href="/admin">
                            <Button variant="outline" size="sm" className="mt-2" data-testid="button-review-go-to-admin">
                              Go to Admin
                            </Button>
                          </Link>
                        )}
                      </div>
                    </div>
                  )}

                  {!allHaveCategory && selectedReviewFiles.length > 0 && (
                    <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg p-3 flex items-start gap-3">
                      <Info className="w-4 h-4 text-amber-600 dark:text-amber-400 mt-0.5 shrink-0" />
                      <p className="text-sm text-amber-700 dark:text-amber-400">
                        Some selected files are missing a document category. Assign one individually or use the bulk action above.
                      </p>
                    </div>
                  )}

                  <div className="flex items-center justify-between">
                    <Button
                      variant="outline"
                      onClick={() => setActiveTab("upload")}
                      className="gap-2"
                      data-testid="button-back-to-upload"
                    >
                      <ArrowRight className="w-4 h-4 rotate-180" />
                      Back to Upload
                    </Button>
                    <Button
                      size="lg"
                      onClick={handleUpload}
                      disabled={!canUpload || isUploading}
                      className="gap-2 min-w-[200px]"
                      data-testid="button-upload"
                    >
                      {isUploading ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          Uploading to Workday...
                        </>
                      ) : (
                        <>
                          <Send className="w-4 h-4" />
                          Upload {selectedReviewFiles.length} Document{selectedReviewFiles.length !== 1 ? "s" : ""} to Workday
                        </>
                      )}
                    </Button>
                  </div>
                </>
              )}
            </motion.div>
          </TabsContent>

          {/* RESULTS TAB */}
          <TabsContent value="results">
            <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3 }}>
              {uploadResults ? (
                <div className="space-y-6">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <Card className="border border-card-border">
                      <CardContent className="pt-6">
                        <div className="text-center">
                          <p className="text-3xl font-bold" data-testid="text-total-files">
                            {uploadResults.results.length}
                          </p>
                          <p className="text-sm text-muted-foreground">Total Files</p>
                        </div>
                      </CardContent>
                    </Card>
                    <Card className="border border-green-200 dark:border-green-800 bg-green-50/50 dark:bg-green-900/10">
                      <CardContent className="pt-6">
                        <div className="text-center">
                          <p className="text-3xl font-bold text-green-600 dark:text-green-400" data-testid="text-total-success">
                            {uploadResults.totalSuccess}
                          </p>
                          <p className="text-sm text-green-700 dark:text-green-400">Succeeded</p>
                        </div>
                      </CardContent>
                    </Card>
                    <Card className="border border-red-200 dark:border-red-800 bg-red-50/50 dark:bg-red-900/10">
                      <CardContent className="pt-6">
                        <div className="text-center">
                          <p className="text-3xl font-bold text-red-600 dark:text-red-400" data-testid="text-total-failed">
                            {uploadResults.totalFailed}
                          </p>
                          <p className="text-sm text-red-700 dark:text-red-400">Failed</p>
                        </div>
                      </CardContent>
                    </Card>
                  </div>

                  <Card className="border border-card-border">
                    <CardHeader>
                      <CardTitle className="text-base">Upload Details</CardTitle>
                    </CardHeader>
                    <Separator />
                    <ScrollArea className="max-h-[400px]">
                      <div className="divide-y divide-border">
                        {uploadResults.results.map((r, i) => (
                          <div key={i} className="px-4 py-3 flex items-start gap-3">
                            {r.success ? (
                              <CheckCircle2 className="w-5 h-5 text-green-600 dark:text-green-400 mt-0.5 shrink-0" />
                            ) : (
                              <XCircle className="w-5 h-5 text-red-600 dark:text-red-400 mt-0.5 shrink-0" />
                            )}
                            <div className="flex-1 min-w-0">
                              <p className="text-sm font-medium" data-testid={`text-result-filename-${i}`}>
                                {r.filename}
                              </p>
                              <p className={`text-xs mt-0.5 ${r.success ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400"}`}>
                                {r.message}
                              </p>
                            </div>
                          </div>
                        ))}
                      </div>
                    </ScrollArea>
                  </Card>

                  <div className="flex justify-center">
                    <Button
                      variant="outline"
                      onClick={() => {
                        clearAll();
                        setActiveTab("upload");
                      }}
                      className="gap-2"
                      data-testid="button-new-upload"
                    >
                      <Upload className="w-4 h-4" />
                      Start New Upload
                    </Button>
                  </div>
                </div>
              ) : (
                <Card className="border border-card-border">
                  <CardContent className="flex flex-col items-center justify-center py-20">
                    <div className="w-16 h-16 rounded-2xl bg-muted flex items-center justify-center mb-4">
                      <CheckCircle2 className="w-8 h-8 text-muted-foreground" />
                    </div>
                    <h3 className="text-lg font-semibold mb-1">No results yet</h3>
                    <p className="text-sm text-muted-foreground">
                      Upload documents to see results here.
                    </p>
                  </CardContent>
                </Card>
              )}
            </motion.div>
          </TabsContent>
        </Tabs>
      </main>
    </div>
  );
}
