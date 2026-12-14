import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { submitSafely } from "@/lib/pagination";
import { trpc } from "@/lib/trpc";
import { LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";

interface CreateOrEditPlaylistDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: "create" | "edit";
  playlistPublicId?: string;
  initialTitle?: string;
  initialDescription?: string | null;
  initialVisibility?: "public" | "private";
  onCompleted?: (playlistPublicId: string) => void;
}

export function CreateOrEditPlaylistDialog({
  open,
  onOpenChange,
  mode,
  playlistPublicId,
  initialTitle = "",
  initialDescription = "",
  initialVisibility = "private",
  onCompleted,
}: CreateOrEditPlaylistDialogProps) {
  const utils = trpc.useUtils();
  const [title, setTitle] = useState(initialTitle);
  const [description, setDescription] = useState(initialDescription ?? "");
  const [visibility, setVisibility] = useState<"public" | "private">(initialVisibility);

  useEffect(() => {
    if (open) {
      setTitle(initialTitle);
      setDescription(initialDescription ?? "");
      setVisibility(initialVisibility);
    }
  }, [open, initialTitle, initialDescription, initialVisibility]);

  const createMutation = trpc.playlist.create.useMutation({
    onSuccess: async (created) => {
      await utils.playlist.listMine.invalidate();
      toast.success("Playlist created");
      onOpenChange(false);
      onCompleted?.(created.publicId);
    },
    onError: (err) => toast.error(err.message || "Could not create playlist."),
  });

  const updateMutation = trpc.playlist.update.useMutation({
    onSuccess: async (updated) => {
      await Promise.all([
        utils.playlist.listMine.invalidate(),
        utils.playlist.getById.invalidate({ playlistPublicId: updated.publicId }),
      ]);
      toast.success("Playlist updated");
      onOpenChange(false);
      onCompleted?.(updated.publicId);
    },
    onError: (err) => toast.error(err.message || "Could not update playlist."),
  });

  const isPending = createMutation.isPending || updateMutation.isPending;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedTitle = title.trim();
    if (!trimmedTitle) return;

    await submitSafely(async () => {
      if (mode === "create") {
        await createMutation.mutateAsync({
          title: trimmedTitle,
          description: description.trim() || null,
          visibility,
        });
      } else if (playlistPublicId) {
        await updateMutation.mutateAsync({
          playlistPublicId,
          title: trimmedTitle,
          description: description.trim() || null,
          visibility,
        });
      }
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{mode === "create" ? "Create Playlist" : "Edit Playlist"}</DialogTitle>
          <DialogDescription>
            {mode === "create"
              ? "Organize videos into a custom public or private playlist."
              : "Update playlist title, description, and visibility."}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="playlist-title">Title</Label>
            <Input
              id="playlist-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Frontend Architecture Talks"
              maxLength={100}
              required
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="playlist-desc">Description</Label>
            <Textarea
              id="playlist-desc"
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Optional summary of what this playlist covers..."
              maxLength={1000}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="playlist-vis">Visibility</Label>
            <Select
              value={visibility}
              onValueChange={(v) => setVisibility(v as "public" | "private")}
            >
              <SelectTrigger id="playlist-vis">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="private">Private (only visible to you)</SelectItem>
                <SelectItem value="public">Public (anyone can view)</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
              disabled={isPending}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={isPending || !title.trim()}>
              {isPending && <LoaderCircle className="mr-1.5 h-4 w-4 animate-spin" />}
              {mode === "create" ? "Create Playlist" : "Save Changes"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
