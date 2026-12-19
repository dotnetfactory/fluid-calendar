import { useEffect, useState } from "react";

import AccessDeniedMessage from "@/components/auth/AccessDeniedMessage";
import AdminOnly from "@/components/auth/AdminOnly";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

import { clearResendInstance } from "@/lib/email/resend";
import { logger } from "@/lib/logger";
import {
  KeyField,
  keyInputProps,
  savedKeysIn,
  withoutKeys,
} from "@/lib/system-settings-keys";

import { useSettingsStore } from "@/store/settings";

import { SettingRow, SettingsSection } from "./SettingsSection";

const LOG_SOURCE = "SystemSettings";

/**
 * System settings component
 * Allows admins to configure system-wide settings
 * Only accessible by admin users
 */
export function SystemSettings() {
  const { system, updateSystemSettings } = useSettingsStore();
  // the keys the server says are set; it never sends the keys themselves
  const [savedKeys, setSavedKeys] = useState<string[]>([]);
  // keys typed here, kept out of the settings store, whose saves send the whole object
  const [typedKeys, setTypedKeys] = useState<Partial<Record<KeyField, string>>>(
    {}
  );

  useEffect(() => {
    // Load settings from API
    fetch("/api/system-settings")
      .then((res) => {
        setSavedKeys((saved) => savedKeysIn(res) ?? saved);
        return res.json();
      })
      .then((data) => {
        updateSystemSettings({
          googleClientId: data.googleClientId,
          outlookClientId: data.outlookClientId,
          outlookTenantId: data.outlookTenantId,
          logLevel: data.logLevel,
          disableHomepage: data.disableHomepage,
        });
      })
      .catch((error) => {
        logger.error(
          "Failed to load system settings",
          { error: error instanceof Error ? error.message : "Unknown error" },
          LOG_SOURCE
        );
      });
  }, [updateSystemSettings]);

  const handleUpdate = async (updates: Partial<typeof system>) => {
    try {
      const response = await fetch("/api/system-settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(updates),
      });
      if (response.ok) setSavedKeys((saved) => savedKeysIn(response) ?? saved);
      const data = await response.json();
      // no key goes into the store, even from a server without this change
      updateSystemSettings(withoutKeys(data));

      // Clear Resend instance if the API key was updated
      if ("resendApiKey" in updates) {
        clearResendInstance();
      }
    } catch (error) {
      logger.error(
        "Failed to update system settings",
        { error: error instanceof Error ? error.message : "Unknown error" },
        LOG_SOURCE
      );
    }
  };

  // a key is saved on its own: the API writes a key only from a save of keys alone
  const updateKey = (field: KeyField, value: string) => {
    setTypedKeys((typed) => ({ ...typed, [field]: value }));
    handleUpdate({ [field]: value });
  };

  return (
    <AdminOnly
      fallback={
        <AccessDeniedMessage message="You do not have permission to access system settings." />
      }
    >
      <SettingsSection
        title="System Settings"
        description="Configure system-wide settings for the application."
      >
        <SettingRow
          label="Google Calendar Integration"
          description={
            <div className="space-y-2">
              <div>
                Configure Google OAuth credentials for calendar integration.
              </div>
              <div>
                To get these credentials:
                <ol className="ml-4 mt-1 list-decimal space-y-1 text-muted-foreground">
                  <li>
                    Go to the{" "}
                    <a
                      href="https://console.cloud.google.com"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-primary hover:underline"
                    >
                      Google Cloud Console
                    </a>
                  </li>
                  <li>Create a new project or select an existing one</li>
                  <li>Enable the Google Calendar API</li>
                  <li>Go to Credentials</li>
                  <li>Create OAuth 2.0 Client ID credentials</li>
                  <li>
                    Add both authorized redirect URIs (one for sign-in, one for
                    connecting a calendar):
                    <ul className="ml-4 mt-1 list-disc">
                      <li>{window.location.origin}/api/auth/callback/google</li>
                      <li>{window.location.origin}/api/calendar/google</li>
                    </ul>
                    <span className="mt-1 block text-xs">
                      These use the URL shown in your browser. The server sends
                      Google back to the host in{" "}
                      <code>NEXTAUTH_URL</code>, so make sure{" "}
                      <code>NEXTAUTH_URL</code> matches this address (otherwise
                      Google returns <code>redirect_uri_mismatch</code>). Google
                      also rejects bare private IPs (e.g.{" "}
                      <code>192.168.x.x</code>) and <code>.local</code>{" "}
                      hostnames - use <code>localhost</code> for local
                      development or a public domain.
                    </span>
                  </li>
                  <li>Copy the Client ID and Client Secret</li>
                </ol>
              </div>
            </div>
          }
        >
          <div className="space-y-4">
            <div className="space-y-2">
              <Label>Google Client ID</Label>
              <Input
                type="text"
                value={system.googleClientId || ""}
                onChange={(e) =>
                  handleUpdate({ googleClientId: e.target.value })
                }
                placeholder="your-client-id.apps.googleusercontent.com"
              />
            </div>

            <div className="space-y-2">
              <Label>Google Client Secret</Label>
              <KeyInput
                value={typedKeys.googleClientSecret}
                saved={savedKeys.includes("googleClientSecret")}
                placeholder="Enter your client secret"
                onChange={(value) => updateKey("googleClientSecret", value)}
              />
            </div>
          </div>
        </SettingRow>

        <SettingRow
          label="Outlook Calendar Integration"
          description={
            <div className="space-y-2">
              <div>
                Configure Microsoft Azure AD credentials for Outlook calendar
                integration.
              </div>
              <div>
                To get these credentials:
                <ol className="ml-4 mt-1 list-decimal space-y-1 text-muted-foreground">
                  <li>
                    Go to the{" "}
                    <a
                      href="https://portal.azure.com/#blade/Microsoft_AAD_RegisteredApps/ApplicationsListBlade"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-primary hover:underline"
                    >
                      Azure Portal
                    </a>
                  </li>
                  <li>Register a new application or select an existing one</li>
                  <li>Add Microsoft Graph Calendar permissions</li>
                  <li>Go to Authentication</li>
                  <li>Add platform and configure OAuth settings</li>
                  <li>
                    Add redirect URI: {window.location.origin}
                    /api/calendar/outlook
                  </li>
                  <li>
                    Copy the Application (client) ID and create a client secret
                  </li>
                </ol>
              </div>
            </div>
          }
        >
          <div className="space-y-4">
            <div className="space-y-2">
              <Label>Outlook Client ID</Label>
              <Input
                type="text"
                value={system.outlookClientId || ""}
                onChange={(e) =>
                  handleUpdate({ outlookClientId: e.target.value })
                }
                placeholder="your-client-id"
              />
            </div>

            <div className="space-y-2">
              <Label>Outlook Client Secret</Label>
              <KeyInput
                value={typedKeys.outlookClientSecret}
                saved={savedKeys.includes("outlookClientSecret")}
                placeholder="Enter your client secret"
                onChange={(value) => updateKey("outlookClientSecret", value)}
              />
            </div>

            <div className="space-y-2">
              <Label>Tenant ID (Optional)</Label>
              <Input
                type="text"
                value={system.outlookTenantId || ""}
                onChange={(e) =>
                  handleUpdate({ outlookTenantId: e.target.value })
                }
                placeholder="common"
              />
              <p className="text-sm text-muted-foreground">
                Leave empty to allow any Microsoft account (recommended)
              </p>
            </div>
          </div>
        </SettingRow>

        <SettingRow label="Homepage" description="Configure homepage behavior">
          <div className="space-y-2">
            <Label>Disable Homepage</Label>
            <Select
              value={system.disableHomepage ? "true" : "false"}
              onValueChange={(value) =>
                handleUpdate({ disableHomepage: value === "true" })
              }
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="false">Show Homepage</SelectItem>
                <SelectItem value="true">Redirect to Login/Calendar</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-sm text-muted-foreground">
              When enabled, the homepage (/) will redirect to the login page for
              unauthenticated users or to the calendar for authenticated users.
            </p>
          </div>
        </SettingRow>

        <SettingRow
          label="Email Service"
          description="Configure email service settings"
        >
          <div className="space-y-2">
            <Label>Resend API Key</Label>
            <KeyInput
              value={typedKeys.resendApiKey}
              saved={savedKeys.includes("resendApiKey")}
              placeholder="Enter your Resend API key"
              onChange={(value) => updateKey("resendApiKey", value)}
            />
            <p className="text-sm text-muted-foreground">
              API key for the Resend email service. Required for sending emails.
            </p>
          </div>
        </SettingRow>
      </SettingsSection>
    </AdminOnly>
  );
}

// a provider key's input: what was typed here, or, for a saved key, an empty field that says so
// and a Clear button
function KeyInput({
  value,
  saved,
  placeholder,
  onChange,
}: {
  value: string | undefined;
  saved: boolean;
  placeholder: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="flex gap-2">
      <Input
        type="password"
        {...keyInputProps(value, saved, placeholder)}
        onChange={(e) => onChange(e.target.value)}
      />
      {saved && !value && (
        <Button type="button" variant="outline" onClick={() => onChange("")}>
          Clear
        </Button>
      )}
    </div>
  );
}
