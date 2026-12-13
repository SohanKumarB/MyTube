import { useAuth } from "@/_core/hooks/useAuth";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { formatRelativeDate } from "@/lib/format";
import { mergeUniqueByKey, submitSafely } from "@/lib/pagination";
import { trpc } from "@/lib/trpc";
import { LoaderCircle, MessageSquare, Pencil, Reply, Send, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { toast } from "sonner";

const PAGE_SIZE = 15;

export interface CommentViewItem {
  id: number;
  parentId: number | null;
  body: string;
  createdAt: Date | string;
  updatedAt: Date | string;
  isEdited: boolean;
  canEdit: boolean;
  canDelete: boolean;
  author: {
    userId: number;
    displayName: string;
    handle: string | null;
    avatarUrl: string | null;
  };
  replies?: CommentViewItem[];
}

interface CommentItemProps {
  comment: CommentViewItem;
  isAuthenticated: boolean;
  onReplySubmit: (parentId: number, body: string) => Promise<boolean>;
  onEditSubmit: (commentId: number, body: string) => Promise<boolean>;
  onRequestDelete: (commentId: number) => void;
  isMutating: boolean;
}

function CommentRow({
  comment,
  isAuthenticated,
  onReplySubmit,
  onEditSubmit,
  onRequestDelete,
  isMutating,
}: CommentItemProps) {
  const [isEditing, setIsEditing] = useState(false);
  const [editBody, setEditBody] = useState(comment.body);
  const [isReplying, setIsReplying] = useState(false);
  const [replyBody, setReplyBody] = useState("");

  const initials = comment.author.displayName
    .split(" ")
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  const authorBadge = (
    <Avatar className="h-8 w-8 shrink-0 border border-border">
      {comment.author.avatarUrl && (
        <AvatarImage src={comment.author.avatarUrl} alt={comment.author.displayName} />
      )}
      <AvatarFallback className="bg-secondary text-[11px] font-bold">
        {initials || "MT"}
      </AvatarFallback>
    </Avatar>
  );

  return (
    <div className="space-y-3">
      <div className="flex gap-3">
        {comment.author.handle ? (
          <Link href={`/channel/${comment.author.handle}`}>{authorBadge}</Link>
        ) : (
          authorBadge
        )}

        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {comment.author.handle ? (
              <Link
                href={`/channel/${comment.author.handle}`}
                className="font-semibold text-foreground hover:text-primary"
              >
                {comment.author.displayName}
              </Link>
            ) : (
              <span className="font-semibold text-foreground">{comment.author.displayName}</span>
            )}
            <span className="text-muted-foreground">{formatRelativeDate(comment.createdAt)}</span>
            {comment.isEdited && <span className="text-muted-foreground">(edited)</span>}
          </div>

          {isEditing ? (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!editBody.trim()) return;
                const ok = await onEditSubmit(comment.id, editBody.trim());
                if (ok) {
                  setIsEditing(false);
                }
              }}
              className="space-y-2"
            >
              <Textarea
                value={editBody}
                onChange={(e) => setEditBody(e.target.value)}
                maxLength={2000}
                rows={2}
                required
              />
              <div className="flex gap-2">
                <Button type="submit" size="sm" disabled={isMutating || !editBody.trim()}>
                  Save
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setEditBody(comment.body);
                    setIsEditing(false);
                  }}
                >
                  Cancel
                </Button>
              </div>
            </form>
          ) : (
            <p className="text-sm text-foreground/95 whitespace-pre-wrap break-words leading-relaxed">
              {comment.body}
            </p>
          )}

          {!isEditing && (
            <div className="flex items-center gap-2 pt-0.5">
              {isAuthenticated && (
                <button
                  type="button"
                  onClick={() => setIsReplying((prev) => !prev)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground"
                >
                  <Reply className="h-3 w-3" />
                  Reply
                </button>
              )}
              {comment.canEdit && (
                <button
                  type="button"
                  onClick={() => {
                    setEditBody(comment.body);
                    setIsEditing(true);
                  }}
                  className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground"
                >
                  <Pencil className="h-3 w-3" />
                  Edit
                </button>
              )}
              {comment.canDelete && (
                <button
                  type="button"
                  onClick={() => onRequestDelete(comment.id)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-destructive/80 hover:text-destructive"
                >
                  <Trash2 className="h-3 w-3" />
                  Delete
                </button>
              )}
            </div>
          )}

          {isReplying && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!replyBody.trim()) return;
                const ok = await onReplySubmit(comment.parentId ?? comment.id, replyBody.trim());
                if (ok) {
                  setReplyBody("");
                  setIsReplying(false);
                }
              }}
              className="mt-2 space-y-2"
            >
              <Textarea
                value={replyBody}
                onChange={(e) => setReplyBody(e.target.value)}
                placeholder={`Reply to ${comment.author.displayName}...`}
                maxLength={2000}
                rows={2}
                required
              />
              <div className="flex gap-2">
                <Button type="submit" size="sm" disabled={isMutating || !replyBody.trim()}>
                  Reply
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setReplyBody("");
                    setIsReplying(false);
                  }}
                >
                  Cancel
                </Button>
              </div>
            </form>
          )}
        </div>
      </div>

      {comment.replies && comment.replies.length > 0 && (
        <div className="ml-10 space-y-3 border-l border-border pl-4">
          {comment.replies.map((reply) => (
            <CommentRow
              key={reply.id}
              comment={reply}
              isAuthenticated={isAuthenticated}
              onReplySubmit={onReplySubmit}
              onEditSubmit={onEditSubmit}
              onRequestDelete={onRequestDelete}
              isMutating={isMutating}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function VideoComments({ publicId }: { publicId: string }) {
  const { isAuthenticated } = useAuth();
  const utils = trpc.useUtils();
  const [newComment, setNewComment] = useState("");
  const [offset, setOffset] = useState(0);
  const [items, setItems] = useState<CommentViewItem[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [deletingCommentId, setDeletingCommentId] = useState<number | null>(null);

  useEffect(() => {
    setOffset(0);
    setItems([]);
    setTotalCount(0);
    setHasMore(false);
    setNextOffset(null);
    setNewComment("");
  }, [publicId]);

  const commentsQuery = trpc.comment.list.useQuery(
    { publicId, limit: PAGE_SIZE, offset },
    { enabled: Boolean(publicId) }
  );

  useEffect(() => {
    const page = commentsQuery.data;
    if (!page) return;
    setTotalCount(page.totalCount);
    setHasMore(page.hasMore);
    setNextOffset(page.nextOffset);
    setItems((prev) =>
      offset === 0
        ? mergeUniqueByKey([], page.items, (c) => c.id)
        : mergeUniqueByKey(prev, page.items, (c) => c.id)
    );
  }, [commentsQuery.data, offset]);

  const createMutation = trpc.comment.create.useMutation({
    onSuccess: async (result) => {
      setTotalCount(result.totalCount);
      const created = result.comment;
      if (created.parentId === null) {
        setItems((prev) => mergeUniqueByKey([created], prev, (c) => c.id));
      } else {
        setItems((prev) =>
          prev.map((top) =>
            top.id === created.parentId
              ? {
                  ...top,
                  replies: mergeUniqueByKey(top.replies ?? [], [created], (r) => r.id),
                }
              : top
          )
        );
      }
      await utils.video.getById.invalidate({ publicId });
    },
    onError: (err) => toast.error(err.message || "Could not post comment."),
  });

  const updateMutation = trpc.comment.update.useMutation({
    onSuccess: (updated) => {
      setItems((prev) =>
        prev.map((top) => {
          if (top.id === updated.id) {
            return { ...updated, replies: top.replies ?? [] };
          }
          if (top.replies?.some((r) => r.id === updated.id)) {
            return {
              ...top,
              replies: top.replies.map((r) => (r.id === updated.id ? updated : r)),
            };
          }
          return top;
        })
      );
      toast.success("Comment updated");
    },
    onError: (err) => toast.error(err.message || "Could not update comment."),
  });

  const deleteMutation = trpc.comment.delete.useMutation({
    onSuccess: async (result, variables) => {
      setTotalCount(result.totalCount);
      setItems((prev) =>
        prev
          .filter((top) => top.id !== variables.commentId)
          .map((top) => ({
            ...top,
            replies: (top.replies ?? []).filter((r) => r.id !== variables.commentId),
          }))
      );
      await utils.video.getById.invalidate({ publicId });
      toast.success("Comment deleted");
    },
    onError: (err) => toast.error(err.message || "Could not delete comment."),
  });

  const isMutating =
    createMutation.isPending || updateMutation.isPending || deleteMutation.isPending;

  const isInitialLoading = commentsQuery.isLoading && items.length === 0;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <MessageSquare className="h-4 w-4 text-primary" />
          <span>Comments ({totalCount.toLocaleString()})</span>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        {isAuthenticated ? (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!newComment.trim()) return;
              const ok = await submitSafely(() =>
                createMutation.mutateAsync({ publicId, body: newComment.trim() })
              );
              if (ok) {
                setNewComment("");
              }
            }}
            className="space-y-2.5"
          >
            <Textarea
              value={newComment}
              onChange={(e) => setNewComment(e.target.value)}
              placeholder="Add a comment..."
              maxLength={2000}
              rows={3}
              required
            />
            <div className="flex items-center justify-between">
              <span className="text-[11px] text-muted-foreground">
                {newComment.trim().length}/2000
              </span>
              <Button
                type="submit"
                size="sm"
                className="gap-1.5"
                disabled={isMutating || !newComment.trim()}
              >
                {createMutation.isPending ? (
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                Comment
              </Button>
            </div>
          </form>
        ) : (
          <div className="flex items-center justify-between rounded-lg border border-border bg-muted/30 p-3 text-xs">
            <span className="text-muted-foreground">Sign in to post comments and replies.</span>
            <Button asChild size="sm" variant="outline">
              <Link href="/auth">Sign In</Link>
            </Button>
          </div>
        )}

        {isInitialLoading ? (
          <div className="py-6 text-center text-xs text-muted-foreground">
            Loading comments...
          </div>
        ) : items.length === 0 ? (
          <div className="py-6 text-center text-xs text-muted-foreground">
            No comments yet. Be the first to start the discussion.
          </div>
        ) : (
          <div className="space-y-5">
            {items.map((comment) => (
              <CommentRow
                key={comment.id}
                comment={comment}
                isAuthenticated={isAuthenticated}
                isMutating={isMutating}
                onReplySubmit={(parentId, body) =>
                  submitSafely(() => createMutation.mutateAsync({ publicId, parentId, body }))
                }
                onEditSubmit={(commentId, body) =>
                  submitSafely(() => updateMutation.mutateAsync({ commentId, body }))
                }
                onRequestDelete={(commentId) => setDeletingCommentId(commentId)}
              />
            ))}

            {hasMore && nextOffset !== null && (
              <div className="flex justify-center pt-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    if (!commentsQuery.isFetching && nextOffset !== null) {
                      setOffset(nextOffset);
                    }
                  }}
                  disabled={commentsQuery.isFetching}
                >
                  {commentsQuery.isFetching ? "Loading..." : "Load more comments"}
                </Button>
              </div>
            )}
          </div>
        )}
      </CardContent>

      <AlertDialog
        open={deletingCommentId !== null}
        onOpenChange={(open) => !open && setDeletingCommentId(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete comment?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently remove the comment and any replies attached to it.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                if (deletingCommentId === null) return;
                const id = deletingCommentId;
                setDeletingCommentId(null);
                void submitSafely(() => deleteMutation.mutateAsync({ commentId: id }));
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
