import { t } from "../../lib/i18n";
import type { Guide } from "./store";

export type Step = {
  selector: string;
  title: string;
  body: string;
  action?: string;
  actionKind?: "click" | "fillHello" | "waitForInstall" | "waitForCredential" | "waitForHealth";
  optional?: boolean;
  /** Informational step that can be skipped when its view is not on screen. */
  skipIfMissing?: boolean;
  /** Advance when a Harness is already installed and no market choice remains. */
  skipWhenInstalled?: boolean;
};

export function getGuides(): Record<Guide, { title: string; steps: Step[] }> {
  return {
    intro: {
      title: t("Workspace basics"),
      steps: [
        {
          selector: "[data-guide=new]",
          title: t("Start a conversation"),
          body: t("Each conversation pairs a project folder with an AI tool. Once a Host is online, start here to choose both."),
        },
        {
          selector: "[data-guide=search]",
          title: t("Find past work"),
          body: t("Conversations are grouped by workspace. Try clicking the magnifier to open or close search."),
          action: t("Toggle search"),
        },
        {
          selector: "[data-guide=settings]",
          title: t("Make it yours"),
          body: t("Use the gear to connect servers, manage plugins, or change the language and appearance."),
        },
        {
          selector: "[data-guide=settings]",
          title: t("Find guides in Settings"),
          body: t("Open Settings and look under About & updates to replay this introduction or browse the other guides."),
          action: t("Open settings"),
        },
      ],
    },
    harness: {
      title: t("Set up your first AI tool"),
      steps: [
        {
          selector: "[data-guide=empty-workspace]",
          title: t("This is a new workspace"),
          body: t("No conversation has been created yet. We will prepare the Harness and its Profile first, then create the first conversation at the end of this guide."),
          skipIfMissing: true,
        },
        {
          selector: "[data-guide=settings]",
          title: t("Open settings"),
          body: t("ACP Remote connects to a Host first. The built-in local Host is ready on a fresh installation, so we can install an AI tool next."),
          action: t("Open settings"),
        },
        {
          selector: "[data-guide=plugins]",
          title: t("Open Plugins"),
          body: t("Harness plugins describe how ACP Remote starts an AI tool. Install one from the official plugin market to begin."),
          action: t("Open Plugins"),
        },
        {
          selector: "[data-guide=market-harness]",
          title: t("Browse Harness plugins"),
          body: t("Open the Harness category in the official plugin market, then choose the AI tool you want to install."),
          action: t("Show Harness plugins"),
        },
        {
          selector: "[data-guide=harness-choice]",
          title: t("Choose and install a Harness"),
          body: t("Choose the Harness you want to use, then click its Install button. Review and trust that plugin when prompted. The tutorial will continue after the installation succeeds."),
          actionKind: "waitForInstall",
          skipWhenInstalled: true,
        },
        {
          selector: "[data-guide=harness-settings]",
          title: t("Open Harness setup"),
          body: t("Open the installed Harness settings. We will check its managed runtime, credentials, Profile and health before creating a conversation."),
          action: t("Open Harness setup"),
        },
        {
          selector: '[data-guide^="auth-save:"], [data-guide=credential-save], [data-guide=profile-save], [data-guide=auth-status]',
          title: t("Configure the credential"),
          body: t("Sign in with the account required by this Harness or enter its API key, then save it. The guide continues after the credential is saved. Secret values stay in the plugin secret store and are injected only when the Harness starts."),
          actionKind: "waitForCredential",
          optional: true,
        },
        {
          selector: "[data-guide=health]",
          title: t("Run a health check"),
          body: t("Run the health check after saving credentials. The check may take a few seconds because it starts a temporary ACP session. The result will remain visible even when the provider or model still needs configuration."),
          action: t("Check health"),
          actionKind: "waitForHealth",
        },
        {
          selector: "[data-guide=health-status]",
          title: t("Read the health result"),
          body: t("Healthy means the runtime, CLI and ACP session are ready. Degraded or unavailable shows the exact reason. A provider or model error can be fixed in the first conversation, where choosing a model creates the isolated Profile."),
        },
        {
          selector: "[data-guide=profile-status]",
          title: t("Understand the managed Profile"),
          body: t("The Profile is created after you choose a provider and model in the first conversation. It is isolated by Host and Harness, and later settings can rename it or switch the active Profile."),
        },
        {
          selector: "[data-guide=close-settings]",
          title: t("Return to the workspace"),
          body: t("Close Settings when the Harness is ready. The next step creates the first conversation with the selected Harness."),
          action: t("Close Settings"),
        },
        {
          selector: "[data-guide=new]",
          title: t("Create the first conversation"),
          body: t("Open New conversation, choose the connected Host, the Harness you just configured, and a workspace directory."),
          action: t("New conversation"),
        },
        {
          selector: "[data-guide=create]",
          title: t("Open the conversation draft"),
          body: t("Confirm the Host, Harness and workspace choices to open the conversation draft."),
          action: t("Open draft"),
        },
        {
          selector: "[data-guide=model]",
          title: t("Choose a model"),
          body: t("Choose the provider and model for this conversation. This creates or updates the isolated Profile for the selected Host and Harness, and the route can be changed later."),
          optional: true,
        },
        {
          selector: "[data-guide=thinking]",
          title: t("Choose thinking strength"),
          body: t("Choose a thinking or reasoning strength when this Harness provides one. If the Harness has no such option, the guide will continue automatically."),
          optional: true,
        },
        {
          selector: "[data-guide=options]",
          title: t("Confirm conversation options"),
          body: t("The provider, model and thinking choices are now attached to this conversation and its active Profile. This is the Profile that the Harness health check and future sessions will use."),
        },
        {
          selector: "[data-guide=message]",
          title: t("Prepare the first Hello prompt"),
          body: t("Use the guided Hello prompt below as the first request. You can edit it before sending."),
          action: t("Fill Hello prompt"),
          actionKind: "fillHello",
        },
        {
          selector: "[data-guide=send]",
          title: t("Send the first prompt"),
          body: t("Click Send to start the first turn. Errors will remain visible in the conversation and in Harness health status."),
          action: t("Send Hello"),
        },
      ],
    },
    servers: {
      title: t("Connect an SSH server"),
      steps: [
        {
          selector: "[data-guide=settings]",
          title: t("Open settings"),
          body: t("Click the gear in the sidebar to see the settings categories."),
          action: t("Open settings"),
        },
        {
          selector: "[data-guide=servers]",
          title: t("Choose Servers"),
          body: t("Click Servers to see saved connections and add a remote Host."),
          action: t("Open Servers"),
        },
        {
          selector: "[data-guide=add]",
          title: t("Choose a connection method"),
          body: t("Pick an alias from your SSH config, or enter the host, user and port manually."),
        },
        {
          selector: "#server-name",
          title: t("Recognize this Host later"),
          body: t("A name like “Build server” helps identify this Host. Save and connect only when ready."),
        },
      ],
    },
    conversation: {
      title: t("Set up a conversation"),
      steps: [
        {
          selector: "[data-guide=new]",
          title: t("Open the conversation form"),
          body: t("Click New conversation to see the options. No conversation is created yet."),
          action: t("New conversation"),
        },
        {
          selector: "[data-guide=host]",
          title: t("Where should the tool run?"),
          body: t("Select a connected Host. This conversation stays on that machine."),
        },
        {
          selector: "[data-guide=harness]",
          title: t("Select a Harness"),
          body: t("A Harness runs the AI tool. Choose an available instance on this Host. Unavailable tools need to be installed first."),
        },
        {
          selector: "[data-guide=directory]",
          title: t("Choose a project folder"),
          body: t("Pick the folder for this task. For a remote Host, check where the files live and where commands can run before creating."),
        },
      ],
    },
    plugins: {
      title: t("Find and manage plugins"),
      steps: [
        {
          selector: "[data-guide=settings]",
          title: t("Open settings"),
          body: t("Click the gear in the sidebar to see the settings categories."),
          action: t("Open settings"),
        },
        {
          selector: "[data-guide=plugins]",
          title: t("Choose Plugins"),
          body: t("Click Plugins to see installed extensions and the market."),
          action: t("Open Plugins"),
        },
        {
          selector: "[data-guide=installed]",
          title: t("Manage installed plugins"),
          body: t("Check which plugins are enabled. Disable a plugin here when you no longer need it."),
        },
        {
          selector: "[data-guide=market]",
          title: t("Browse the market"),
          body: t("Review the source and description before installing. Enabled plugins run local code."),
        },
      ],
    },
  };
}
