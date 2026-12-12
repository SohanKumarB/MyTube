import { PageHeader } from "@/components/common/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { trpc } from "@/lib/trpc";
import { Film, UploadCloud } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

export default function UploadPage() {
  const categoriesQuery = trpc.categories.list.useQuery(undefined, { staleTime: 60_000 });
  const [selectedFile, setSelectedFile] = useState<{ name: string; sizeMb: string } | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [categorySlug, setCategorySlug] = useState("education");
  const [visibility, setVisibility] = useState("public");

  const handleFileChange = (file: File | undefined) => {
    if (!file) return;
    setSelectedFile({
      name: file.name,
      sizeMb: `${(file.size / (1024 * 1024)).toFixed(2)} MB`,
    });
    if (!title.trim()) {
      setTitle(file.name.replace(/\.[^.]+$/, ""));
    }
  };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    toast.info("Video upload storage & processing endpoints are scheduled for Phase 3 & 4.");
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <PageHeader
        eyebrow="Creator Upload"
        title="Upload Video"
        description="Prepare video metadata, visibility, and category assignment."
        actions={<Badge variant="secondary">Backend upload in Phase 3/4</Badge>}
      />

      <form onSubmit={handleSubmit} className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Video File</CardTitle>
            <CardDescription>Select an MP4, WebM, or MOV video file from your device.</CardDescription>
          </CardHeader>
          <CardContent>
            <label className="flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed border-border bg-muted/30 px-6 py-10 text-center transition-colors hover:border-primary/60 hover:bg-muted/50">
              <UploadCloud className="mb-3 h-10 w-10 text-primary" />
              {selectedFile ? (
                <div className="space-y-1">
                  <div className="flex items-center justify-center gap-2 text-sm font-semibold text-foreground">
                    <Film className="h-4 w-4 text-primary" />
                    <span>{selectedFile.name}</span>
                  </div>
                  <p className="text-xs text-muted-foreground">{selectedFile.sizeMb} selected</p>
                </div>
              ) : (
                <>
                  <span className="text-sm font-semibold text-foreground">Click to choose a video file</span>
                  <span className="mt-1 text-xs text-muted-foreground">MP4, WebM, MOV supported</span>
                </>
              )}
              <input
                type="file"
                accept="video/*"
                className="sr-only"
                onChange={(e) => handleFileChange(e.target.files?.[0])}
              />
            </label>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Video Details</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="video-title">Title</Label>
              <Input
                id="video-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Give your video a clear, descriptive title"
                required
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="video-description">Description</Label>
              <Textarea
                id="video-description"
                rows={4}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Tell viewers what your video covers..."
              />
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label>Category</Label>
                <Select value={categorySlug} onValueChange={setCategorySlug}>
                  <SelectTrigger>
                    <SelectValue placeholder="Select category" />
                  </SelectTrigger>
                  <SelectContent>
                    {(categoriesQuery.data ?? []).map((cat) => (
                      <SelectItem key={cat.id} value={cat.slug}>
                        {cat.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label>Visibility</Label>
                <Select value={visibility} onValueChange={setVisibility}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="public">Public</SelectItem>
                    <SelectItem value="unlisted">Unlisted</SelectItem>
                    <SelectItem value="private">Private</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="flex justify-end pt-2">
              <Button type="submit" disabled={!title.trim()}>
                Save Draft (Phase 3/4)
              </Button>
            </div>
          </CardContent>
        </Card>
      </form>
    </div>
  );
}
