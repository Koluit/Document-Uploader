import { useState, useCallback, useRef } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { Link } from "wouter";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/hooks/use-toast";
import {
  ArrowLeft, Shield, Settings, History, Trash2, Upload, List, X, Plus, Pencil, Check, Users
} from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { CategoryMapping } from "@shared/schema";
import { DOCUMENT_CATEGORY_ID_TYPES } from "@shared/schema";
import { readCategoryFile, mergeCategories, syncCategories } from "@/lib/config";
import { WorkdayCategorySync } from "@/components/workday-category-sync";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { UserMenu } from "@/components/user-menu";
import { ConnectionTab } from "@/components/admin/connection-tab";
import { UsersTab } from "@/components/admin/users-tab";
import { SecurityCard } from "@/components/admin/security-card";
import { HistoryTab } from "@/components/admin/history-tab";

export default function Admin() {
  const { toast } = useToast();
  const [activeTab, setActiveTab] = useState("config");

  const { data: categoryData } = useQuery<{ categories: CategoryMapping[]; isCustom: boolean }>({
    queryKey: ["/api/categories"],
  });
  const categories = categoryData?.categories ?? [];
  const { data: connectionStatus } = useQuery<{ configured: boolean }>({
    queryKey: ["/api/connection/status"],
  });
  const isCustom = categoryData?.isCustom ?? false;

  const saveCategoryList = useMutation({
    mutationFn: async (list: CategoryMapping[]) => {
      const response = await apiRequest("PUT", "/api/categories", { categories: list });
      return response.json();
    },
    onSuccess: (result) => {
      queryClient.setQueryData(["/api/categories"], result);
      queryClient.invalidateQueries({ queryKey: ["/api/audit"] });
    },
    onError: (e) => toast({ title: "Categories not saved", description: e.message, variant: "destructive" }),
  });
  // Edits are based on the current list, so wait for each save before allowing another.
  const [isReadingFile, setIsReadingFile] = useState(false);
  // Drag and drop is not blocked by the disabled fieldset, so also guard against a second file.
  const readingFile = useRef(false);
  const categoriesBusy = !categoryData || saveCategoryList.isPending || isReadingFile;

  const [isDraggingCsv, setIsDraggingCsv] = useState(false);
  const [importMode, setImportMode] = useState<"replace" | "append">("replace");

  const [editingIdx, setEditingIdx] = useState<number | null>(null);
  const [editForm, setEditForm] = useState<CategoryMapping>({ name: "", id: "", idType: "Document_Category_ID", description: "", inactive: false, usage: "" });
  const [showAddForm, setShowAddForm] = useState(false);
  const [addForm, setAddForm] = useState<CategoryMapping>({ name: "", id: "", idType: "Document_Category_ID", description: "", inactive: false, usage: "" });

  const persistCategories = (updated: CategoryMapping[], onSaved?: () => void) => {
    // A file dropped before the list has loaded must not overwrite it.
    if (!categoryData) return;
    saveCategoryList.mutate(updated, { onSuccess: onSaved });
  };

  const handleWorkdaySync = async (incoming: CategoryMapping[], mode: "replace" | "append") => {
    if (!categoryData) throw new Error("Categories are still loading. Try again.");
    const merged = syncCategories(categories, incoming, mode);
    await saveCategoryList.mutateAsync(merged);
    setEditingIdx(null);
    const action = mode === "replace" ? "replaced existing" : "added to existing";
    const summary = `${incoming.length} categories received from Workday (${action}). ${merged.length} total.`;
    toast({ title: "Categories Synced", description: summary });
    return summary;
  };

  const handleCategoryFile = useCallback(async (file: File) => {
    if (readingFile.current) return;
    readingFile.current = true;
    setIsReadingFile(true);
    try {
      const parsed = await readCategoryFile(file);
      if (parsed.length === 0) {
        toast({
          title: "No categories found",
          description: "Could not find valid categories. Ensure the file has columns: Document Category Name, ID (at minimum).",
          variant: "destructive",
        });
        return;
      }
      const merged = mergeCategories(categories, parsed, importMode);
      const action = importMode === "replace" ? "replaced existing" : "added to existing";
      persistCategories(merged, () => toast({
        title: "Categories Imported",
        description: `${parsed.length} categor${parsed.length === 1 ? "y" : "ies"} loaded (${action}). ${merged.length} total.`,
      }));
    } catch (error) {
      toast({ title: "File not imported", description: (error as Error).message, variant: "destructive" });
    } finally {
      readingFile.current = false;
      setIsReadingFile(false);
    }
  }, [toast, categories, importMode]);

  const handleFileDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDraggingCsv(false);
    const file = e.dataTransfer.files[0];
    if (file) handleCategoryFile(file);
  }, [handleCategoryFile]);

  const handleFileInput = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) handleCategoryFile(file);
    e.target.value = "";
  }, [handleCategoryFile]);

  const handleResetCategories = () => {
    setEditingIdx(null);
    setShowAddForm(false);
    persistCategories([], () => toast({ title: "Categories Reset", description: "Reverted to default document categories." }));
  };

  const removeCategory = (idx: number) => {
    const updated = categories.filter((_, i) => i !== idx);
    if (updated.length === 0) {
      handleResetCategories();
      return;
    }
    persistCategories(updated);
    if (editingIdx === idx) setEditingIdx(null);
  };

  const startEditing = (idx: number) => {
    setEditingIdx(idx);
    setEditForm({ ...categories[idx] });
    setShowAddForm(false);
  };

  const cancelEditing = () => {
    setEditingIdx(null);
  };

  const saveEditing = () => {
    if (editingIdx === null) return;
    if (!editForm.name.trim() || !editForm.id.trim()) {
      toast({ title: "Validation Error", description: "Name and ID are required.", variant: "destructive" });
      return;
    }
    const duplicate = categories.findIndex((c, i) => i !== editingIdx && c.id === editForm.id.trim());
    if (duplicate >= 0) {
      toast({ title: "Duplicate ID", description: `ID "${editForm.id.trim()}" is already used by "${categories[duplicate].name}".`, variant: "destructive" });
      return;
    }
    const updated = categories.map((c, i) =>
      i === editingIdx ? { ...editForm, name: editForm.name.trim(), id: editForm.id.trim() } : c
    );
    persistCategories(updated, () => {
      setEditingIdx(null);
      toast({ title: "Category Updated", description: `"${editForm.name.trim()}" has been updated.` });
    });
  };

  const handleAddCategory = () => {
    if (!addForm.name.trim() || !addForm.id.trim()) {
      toast({ title: "Validation Error", description: "Name and ID are required.", variant: "destructive" });
      return;
    }
    const duplicate = categories.find((c) => c.id === addForm.id.trim());
    if (duplicate) {
      toast({ title: "Duplicate ID", description: `ID "${addForm.id.trim()}" is already used by "${duplicate.name}".`, variant: "destructive" });
      return;
    }
    const updated = [...categories, { ...addForm, name: addForm.name.trim(), id: addForm.id.trim() }];
    persistCategories(updated, () => {
      setAddForm({ name: "", id: "", idType: "Document_Category_ID", description: "", inactive: false, usage: "" });
      setShowAddForm(false);
      toast({ title: "Category Added", description: `"${addForm.name.trim()}" has been added.` });
    });
  };

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b border-border bg-card/50 backdrop-blur-sm sticky top-0 z-50">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex items-center justify-between h-16">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-lg bg-primary flex items-center justify-center">
                <Settings className="w-5 h-5 text-primary-foreground" />
              </div>
              <div>
                <h1 className="text-lg font-semibold tracking-tight" data-testid="text-admin-title">
                  Admin
                </h1>
                <p className="text-xs text-muted-foreground hidden sm:block">
                  Connection, categories, people & history
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Link href="/">
                <Button variant="outline" size="sm" className="gap-2" data-testid="link-back-home">
                  <ArrowLeft className="w-4 h-4" />
                  <span className="hidden sm:inline">Back to Uploader</span>
                </Button>
              </Link>
              <UserMenu />
            </div>
          </div>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-6">
          <TabsList className="grid w-full grid-cols-4 max-w-xl mx-auto">
            <TabsTrigger value="config" className="gap-2" data-testid="admin-tab-config">
              <Shield className="w-4 h-4" />
              <span className="hidden sm:inline">Connection</span>
            </TabsTrigger>
            <TabsTrigger value="categories" className="gap-2" data-testid="admin-tab-categories">
              <List className="w-4 h-4" />
              <span className="hidden sm:inline">Categories</span>
            </TabsTrigger>
            <TabsTrigger value="users" className="gap-2" data-testid="admin-tab-users">
              <Users className="w-4 h-4" />
              <span className="hidden sm:inline">People</span>
            </TabsTrigger>
            <TabsTrigger value="log" className="gap-2" data-testid="admin-tab-log">
              <History className="w-4 h-4" />
              <span className="hidden sm:inline">History</span>
            </TabsTrigger>
          </TabsList>

          <TabsContent value="config">
            <ConnectionTab />
          </TabsContent>

          <TabsContent value="categories">
            <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3 }}>
              <fieldset disabled={categoriesBusy} className="max-w-4xl mx-auto space-y-6 min-w-0">
                <WorkdayCategorySync configured={connectionStatus?.configured ?? false} onSync={handleWorkdaySync} />
                <Card className="border border-card-border">
                  <CardHeader>
                    <CardTitle className="text-base flex items-center gap-2">
                      <Upload className="w-4 h-4 text-primary" />
                      Import Category Mapping
                    </CardTitle>
                    <CardDescription>
                      Upload a CSV or Excel file with document category mappings. Expected columns: Document Category Name, ID, Description, Inactive, Usage.
                    </CardDescription>
                  </CardHeader>
                  <Separator />
                  <CardContent className="pt-6 space-y-4">
                    <div className="flex items-center gap-4 mb-2">
                      <Label className="text-sm font-medium shrink-0">Import mode:</Label>
                      <div className="flex items-center gap-4">
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="radio"
                            name="importMode"
                            checked={importMode === "replace"}
                            onChange={() => setImportMode("replace")}
                            className="accent-primary"
                            data-testid="radio-import-replace"
                          />
                          <span className="text-sm">Replace existing</span>
                        </label>
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="radio"
                            name="importMode"
                            checked={importMode === "append"}
                            onChange={() => setImportMode("append")}
                            className="accent-primary"
                            data-testid="radio-import-append"
                          />
                          <span className="text-sm">Add to existing</span>
                        </label>
                      </div>
                    </div>

                    <div
                      className={`border-2 border-dashed rounded-lg p-6 text-center transition-all duration-200 ${
                        isDraggingCsv
                          ? "border-primary bg-primary/5"
                          : "border-border hover:border-primary/50"
                      }`}
                      onDragOver={(e) => { e.preventDefault(); setIsDraggingCsv(true); }}
                      onDragLeave={() => setIsDraggingCsv(false)}
                      onDrop={handleFileDrop}
                    >
                      <Upload className={`w-8 h-8 mx-auto mb-2 ${isDraggingCsv ? "text-primary" : "text-muted-foreground"}`} />
                      <p className="text-sm font-medium mb-1">
                        {isDraggingCsv ? "Drop file here" : "Drag & drop a CSV or Excel file here"}
                      </p>
                      <p className="text-xs text-muted-foreground mb-3">
                        Supports .csv, .tsv, .xlsx, .xls formats
                      </p>
                      <label>
                        <input
                          type="file"
                          className="hidden"
                          accept=".csv,.tsv,.txt,.xlsx,.xls"
                          onChange={handleFileInput}
                          data-testid="input-category-file"
                        />
                        <Button variant="outline" size="sm" className="gap-2 cursor-pointer" asChild>
                          <span>
                            <Upload className="w-4 h-4" />
                            Select File
                          </span>
                        </Button>
                      </label>
                    </div>

                    <div className="bg-muted rounded-lg p-3 space-y-2">
                      <p className="text-xs font-medium text-muted-foreground">Expected Columns</p>
                      <div className="overflow-x-auto">
                        <table className="text-xs font-mono w-full">
                          <thead>
                            <tr className="text-muted-foreground">
                              <th className="text-left pr-4 pb-1">Document Category Name</th>
                              <th className="text-left pr-4 pb-1">ID</th>
                              <th className="text-left pr-4 pb-1">ID Type</th>
                              <th className="text-left pr-4 pb-1">Description</th>
                              <th className="text-left pr-4 pb-1">Inactive</th>
                              <th className="text-left pb-1">Usage</th>
                            </tr>
                          </thead>
                          <tbody className="text-foreground">
                            <tr><td className="pr-4">Pay Stub</td><td className="pr-4">DC_PAYSTUB</td><td className="pr-4">Document_Category_ID</td><td className="pr-4">Employee pay stub</td><td className="pr-4">No</td><td>Payroll</td></tr>
                            <tr><td className="pr-4">Offer Letter</td><td className="pr-4">DC_OFFER_LETTER</td><td className="pr-4">Document_Category__Workday_Owned__ID</td><td className="pr-4">Job offer document</td><td className="pr-4">No</td><td>Recruiting</td></tr>
                          </tbody>
                        </table>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        Name and ID are required. ID Type defaults to "Document_Category_ID" (custom) if not specified. Valid types: Document_Category_ID, Document_Category__Workday_Owned__ID, WID. Column headers are auto-detected.
                      </p>
                    </div>
                  </CardContent>
                </Card>

                <Card className="border border-card-border">
                  <CardHeader className="pb-3">
                    <div className="flex items-center justify-between">
                      <div>
                        <CardTitle className="text-base flex items-center gap-2">
                          <List className="w-4 h-4 text-primary" />
                          Current Categories
                          {isCustom ? (
                            <Badge variant="secondary" className="text-[10px] bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400">
                              Custom
                            </Badge>
                          ) : (
                            <Badge variant="secondary" className="text-[10px]">
                              Default
                            </Badge>
                          )}
                        </CardTitle>
                        <CardDescription>
                          {categories.length} categor{categories.length === 1 ? "y" : "ies"} available
                          ({categories.filter(c => !c.inactive).length} active, {categories.filter(c => c.inactive).length} inactive).
                        </CardDescription>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => { setShowAddForm(true); setEditingIdx(null); }}
                          className="gap-2"
                          data-testid="button-add-category"
                        >
                          <Plus className="w-4 h-4" />
                          Add
                        </Button>
                        {isCustom && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={handleResetCategories}
                            className="gap-2 text-destructive hover:text-destructive"
                            data-testid="button-reset-categories"
                          >
                            <Trash2 className="w-4 h-4" />
                            Reset
                          </Button>
                        )}
                      </div>
                    </div>
                  </CardHeader>
                  <Separator />

                  {showAddForm && (
                    <>
                      <div className="px-4 py-3 bg-muted/50">
                        <p className="text-xs font-medium text-muted-foreground mb-2">Add New Category</p>
                        <div className="grid grid-cols-6 gap-2">
                          <Input
                            placeholder="Category Name *"
                            value={addForm.name}
                            onChange={(e) => setAddForm({ ...addForm, name: e.target.value })}
                            className="h-8 text-sm"
                            data-testid="input-add-name"
                          />
                          <Input
                            placeholder="ID *"
                            value={addForm.id}
                            onChange={(e) => setAddForm({ ...addForm, id: e.target.value })}
                            className="h-8 text-sm"
                            data-testid="input-add-id"
                          />
                          <Select
                            value={addForm.idType || "Document_Category_ID"}
                            onValueChange={(v) => setAddForm({ ...addForm, idType: v as CategoryMapping["idType"] })}
                          >
                            <SelectTrigger className="h-8 text-xs" data-testid="select-add-idtype">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {DOCUMENT_CATEGORY_ID_TYPES.map((t) => (
                                <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          <Input
                            placeholder="Description"
                            value={addForm.description || ""}
                            onChange={(e) => setAddForm({ ...addForm, description: e.target.value })}
                            className="h-8 text-sm"
                            data-testid="input-add-description"
                          />
                          <Input
                            placeholder="Usage"
                            value={addForm.usage || ""}
                            onChange={(e) => setAddForm({ ...addForm, usage: e.target.value })}
                            className="h-8 text-sm"
                            data-testid="input-add-usage"
                          />
                          <div className="flex items-center gap-2">
                            <Button
                              size="sm"
                              onClick={handleAddCategory}
                              disabled={!addForm.name.trim() || !addForm.id.trim()}
                              className="h-8 gap-1"
                              data-testid="button-confirm-add"
                            >
                              <Plus className="w-3.5 h-3.5" />
                              Add
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => { setShowAddForm(false); setAddForm({ name: "", id: "", idType: "Document_Category_ID", description: "", inactive: false, usage: "" }); }}
                              className="h-8"
                              data-testid="button-cancel-add"
                            >
                              Cancel
                            </Button>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 mt-2">
                          <Checkbox
                            checked={addForm.inactive || false}
                            onCheckedChange={(v) => setAddForm({ ...addForm, inactive: !!v })}
                            data-testid="checkbox-add-inactive"
                          />
                          <span className="text-xs text-muted-foreground">Inactive</span>
                        </div>
                      </div>
                      <Separator />
                    </>
                  )}

                  <div className="overflow-auto max-h-[60vh]">
                    <Table>
                      <TableHeader className="sticky top-0 bg-card z-10">
                        <TableRow>
                          <TableHead className="text-xs">Category Name</TableHead>
                          <TableHead className="text-xs">ID</TableHead>
                          <TableHead className="text-xs">ID Type</TableHead>
                          <TableHead className="text-xs">Description</TableHead>
                          <TableHead className="text-xs w-[70px]">Inactive</TableHead>
                          <TableHead className="text-xs">Usage</TableHead>
                          <TableHead className="text-xs w-[90px]" />
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {categories.map((cat, idx) => (
                          <TableRow
                            key={idx}
                            className={cat.inactive ? "opacity-50" : ""}
                            data-testid={`row-category-${idx}`}
                          >
                            {editingIdx === idx ? (
                              <>
                                <TableCell>
                                  <Input
                                    value={editForm.name}
                                    onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                                    className="h-7 text-sm"
                                    data-testid="input-edit-name"
                                  />
                                </TableCell>
                                <TableCell>
                                  <Input
                                    value={editForm.id}
                                    onChange={(e) => setEditForm({ ...editForm, id: e.target.value })}
                                    className="h-7 text-sm font-mono"
                                    data-testid="input-edit-id"
                                  />
                                </TableCell>
                                <TableCell>
                                  <Select
                                    value={editForm.idType || "Document_Category_ID"}
                                    onValueChange={(v) => setEditForm({ ...editForm, idType: v as CategoryMapping["idType"] })}
                                  >
                                    <SelectTrigger className="h-7 text-xs" data-testid="select-edit-idtype">
                                      <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                      {DOCUMENT_CATEGORY_ID_TYPES.map((t) => (
                                        <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>
                                      ))}
                                    </SelectContent>
                                  </Select>
                                </TableCell>
                                <TableCell>
                                  <Input
                                    value={editForm.description || ""}
                                    onChange={(e) => setEditForm({ ...editForm, description: e.target.value })}
                                    className="h-7 text-sm"
                                    data-testid="input-edit-description"
                                  />
                                </TableCell>
                                <TableCell>
                                  <Checkbox
                                    checked={editForm.inactive || false}
                                    onCheckedChange={(v) => setEditForm({ ...editForm, inactive: !!v })}
                                    data-testid="checkbox-edit-inactive"
                                  />
                                </TableCell>
                                <TableCell>
                                  <Input
                                    value={editForm.usage || ""}
                                    onChange={(e) => setEditForm({ ...editForm, usage: e.target.value })}
                                    className="h-7 text-sm"
                                    data-testid="input-edit-usage"
                                  />
                                </TableCell>
                                <TableCell>
                                  <div className="flex items-center gap-1">
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      onClick={saveEditing}
                                      className="h-7 w-7 p-0 text-green-600 hover:text-green-700"
                                      data-testid="button-save-edit"
                                    >
                                      <Check className="w-3.5 h-3.5" />
                                    </Button>
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      onClick={cancelEditing}
                                      className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
                                      data-testid="button-cancel-edit"
                                    >
                                      <X className="w-3.5 h-3.5" />
                                    </Button>
                                  </div>
                                </TableCell>
                              </>
                            ) : (
                              <>
                                <TableCell className="text-sm" data-testid={`text-category-name-${idx}`}>
                                  {cat.name}
                                </TableCell>
                                <TableCell className="text-sm font-mono text-muted-foreground" data-testid={`text-category-id-${idx}`}>
                                  {cat.id}
                                </TableCell>
                                <TableCell className="text-xs text-muted-foreground" data-testid={`text-category-idtype-${idx}`}>
                                  {cat.idType === "Document_Category__Workday_Owned__ID" ? (
                                    <Badge variant="outline" className="text-[10px] font-mono">WD Owned</Badge>
                                  ) : cat.idType === "WID" ? (
                                    <Badge variant="outline" className="text-[10px] font-mono">WID</Badge>
                                  ) : (
                                    <Badge variant="outline" className="text-[10px] font-mono">Custom</Badge>
                                  )}
                                </TableCell>
                                <TableCell className="text-sm text-muted-foreground" data-testid={`text-category-desc-${idx}`}>
                                  {cat.description || "—"}
                                </TableCell>
                                <TableCell data-testid={`text-category-inactive-${idx}`}>
                                  {cat.inactive ? (
                                    <Badge variant="secondary" className="text-[10px] bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400">
                                      Yes
                                    </Badge>
                                  ) : (
                                    <span className="text-xs text-muted-foreground">No</span>
                                  )}
                                </TableCell>
                                <TableCell className="text-sm text-muted-foreground" data-testid={`text-category-usage-${idx}`}>
                                  {cat.usage || "—"}
                                </TableCell>
                                <TableCell>
                                  <div className="flex items-center gap-1">
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      onClick={() => startEditing(idx)}
                                      className="h-7 w-7 p-0 text-muted-foreground hover:text-primary"
                                      data-testid={`button-edit-category-${idx}`}
                                    >
                                      <Pencil className="w-3.5 h-3.5" />
                                    </Button>
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      onClick={() => removeCategory(idx)}
                                      className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
                                      data-testid={`button-remove-category-${idx}`}
                                    >
                                      <X className="w-3.5 h-3.5" />
                                    </Button>
                                  </div>
                                </TableCell>
                              </>
                            )}
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </Card>
              </fieldset>
            </motion.div>
          </TabsContent>

          <TabsContent value="users">
            <UsersTab />
            <SecurityCard />
          </TabsContent>

          <TabsContent value="log">
            <HistoryTab />
          </TabsContent>
        </Tabs>
      </main>
    </div>
  );
}
