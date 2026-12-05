// v68 (his ask): Profile card in Settings > General. Set a display name and pick a
// photo from local files; both show at the bottom of the sidebar. Local only:
// no account, no sign-in, nothing leaves the machine (one localStorage key).
import { useRef, useState } from "react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar.js";
import { Button } from "@/components/ui/button.js";
import { toast } from "@/components/ui/toast.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import {
  downscaleProfilePhoto,
  useLocalProfile,
  writeLocalProfile,
} from "@/lib/localProfile.js";
import { SettingsGroupCard, SettingsRow } from "@/settings/SettingsPageParts.js";
import { User } from "lucide-react";

export function ProfileSettingsCard() {
  const { intl } = useSparkIntl();
  const profile = useLocalProfile();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const name = nameDraft ?? profile.name;
  const fallbackLetter = (profile.name.trim()[0] ?? "").toUpperCase();

  const commitName = (value: string) => {
    writeLocalProfile({ name: value, photoDataUrl: profile.photoDataUrl });
  };

  const pickPhoto = async (file: File | undefined) => {
    if (!file) return;
    try {
      const photoDataUrl = await downscaleProfilePhoto(file);
      writeLocalProfile({ name: profile.name, photoDataUrl });
      toast(intl.formatMessage({ id: "settings.profile.photoUpdated" }));
    } catch {
      toast(intl.formatMessage({ id: "settings.profile.photoFailed" }));
    }
  };

  return (
    <SettingsGroupCard>
      <SettingsRow
        searchId="settings.profile.title"
        label={intl.formatMessage({ id: "settings.profile.title" })}
        description={intl.formatMessage({ id: "settings.profile.description" })}
        controlLayout="wide"
        detail={
      <div className="flex items-center gap-3">
        <Avatar size="default">
          {profile.photoDataUrl ? (
            <AvatarImage src={profile.photoDataUrl} alt={profile.name || undefined} />
          ) : null}
          <AvatarFallback className="bg-background text-foreground">
            {fallbackLetter || <User className="size-4" />}
          </AvatarFallback>
        </Avatar>
        <div className="min-w-0 flex-1">
          <input
            type="text"
            value={name}
            onChange={(event) => setNameDraft(event.target.value)}
            onBlur={() => {
              commitName(name);
              setNameDraft(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                commitName(name);
                setNameDraft(null);
                event.currentTarget.blur();
              }
            }}
            placeholder={intl.formatMessage({ id: "settings.profile.namePlaceholder" })}
            aria-label={intl.formatMessage({ id: "settings.profile.nameLabel" })}
            className="w-full rounded-md border border-border bg-transparent px-2 py-1 text-ui-base"
          />
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => fileInputRef.current?.click()}
          >
            {intl.formatMessage({ id: "settings.profile.choosePhoto" })}
          </Button>
          {profile.photoDataUrl ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => writeLocalProfile({ name: profile.name, photoDataUrl: "" })}
            >
              {intl.formatMessage({ id: "settings.profile.removePhoto" })}
            </Button>
          ) : null}
        </div>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(event) => {
            void pickPhoto(event.target.files?.[0]);
            event.target.value = "";
          }}
        />
      </div>
        }
      />
    </SettingsGroupCard>
  );
}
