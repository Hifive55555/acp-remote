import { t } from "../../lib/i18n";
import type { Guide } from "./store";

export type Step = { selector: string; title: string; body: string; action?: string };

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
          selector: "[data-guide=market]",
          title: t("Choose a Harness plugin"),
          body: t("Browse the Harness category and install one tool. ACP Remote will prefer a command already on the Host and can fall back to its managed tools directory."),
          action: t("Browse the market"),
        },
        {
          selector: "[data-guide=market]",
          title: t("Finish the installation"),
          body: t("After installing a plugin, open its Harness setup page to install missing components, choose the execution environment, and complete the tool's own sign-in step."),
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
