import { useAuth } from "@/_core/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { trpc } from "@/lib/trpc";
import { Bell, Check, LoaderCircle } from "lucide-react";
import { useLocation } from "wouter";
import { toast } from "sonner";

interface SubscribeButtonProps {
  channelHandle: string;
  showCount?: boolean;
  size?: "sm" | "default";
}

export function SubscribeButton({
  channelHandle,
  showCount = false,
  size = "sm",
}: SubscribeButtonProps) {
  const [, setLocation] = useLocation();
  const { isAuthenticated } = useAuth();
  const utils = trpc.useUtils();

  const stateQuery = trpc.subscription.getState.useQuery(
    { channelHandle },
    { enabled: Boolean(channelHandle), staleTime: 15_000 }
  );

  const subscribeMutation = trpc.subscription.subscribe.useMutation({
    onSuccess: async (next) => {
      utils.subscription.getState.setData({ channelHandle }, next);
      await Promise.all([
        utils.subscription.feed.invalidate(),
        utils.subscription.listChannels.invalidate(),
        utils.channel.byHandle.invalidate({ handle: channelHandle }),
      ]);
      toast.success(`Subscribed to @${channelHandle}`);
    },
    onError: (err) => toast.error(err.message || "Could not subscribe."),
  });

  const unsubscribeMutation = trpc.subscription.unsubscribe.useMutation({
    onSuccess: async (next) => {
      utils.subscription.getState.setData({ channelHandle }, next);
      await Promise.all([
        utils.subscription.feed.invalidate(),
        utils.subscription.listChannels.invalidate(),
        utils.channel.byHandle.invalidate({ handle: channelHandle }),
      ]);
      toast.success(`Unsubscribed from @${channelHandle}`);
    },
    onError: (err) => toast.error(err.message || "Could not unsubscribe."),
  });

  const state = stateQuery.data;
  if (state?.isOwnChannel) {
    return null;
  }

  const isPending = subscribeMutation.isPending || unsubscribeMutation.isPending;
  const isSubscribed = state?.isSubscribed ?? false;
  const count = state?.subscriberCount ?? 0;

  const handleClick = () => {
    if (!isAuthenticated) {
      toast.info("Sign in to subscribe to channels.");
      setLocation("/auth");
      return;
    }
    if (isSubscribed) {
      unsubscribeMutation.mutate({ channelHandle });
    } else {
      subscribeMutation.mutate({ channelHandle });
    }
  };

  return (
    <Button
      type="button"
      size={size}
      variant={isSubscribed ? "secondary" : "default"}
      disabled={isPending || stateQuery.isLoading}
      onClick={handleClick}
      className="gap-1.5 rounded-full"
    >
      {isPending ? (
        <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
      ) : isSubscribed ? (
        <Check className="h-3.5 w-3.5" />
      ) : (
        <Bell className="h-3.5 w-3.5" />
      )}
      <span>{isSubscribed ? "Subscribed" : "Subscribe"}</span>
      {showCount && (
        <span className="ml-0.5 text-xs opacity-80 tabular-nums">
          ({count.toLocaleString()})
        </span>
      )}
    </Button>
  );
}
