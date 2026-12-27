import { Suspense } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SnackbarProvider } from "notistack";
import { Trans, useTranslation } from "react-i18next";
import { mockTranslationServer } from "../../testing/translations";
import Settings from ".";

const Deployed = () => {
  const { t } = useTranslation();
  return (
    <p data-testid="deployed">
      <Trans
        i18nKey="feed_item_deployed"
        t={t}
        values={{ item: "app:1.0.0", target: "eu/test" }}
        components={{ b: <strong /> }}
      />
    </p>
  );
};

beforeAll(() => {
  localStorage.setItem("setting.language", "en");
  (window as any).Notification = {
    permission: "default",
    requestPermission: async () => "default",
  };
  mockTranslationServer();
  require("../../components/I18n");
});

test("renders translations and follows a language change", async () => {
  render(
    <Suspense fallback="loading">
      <SnackbarProvider>
        <Settings />
        <Deployed />
      </SnackbarProvider>
    </Suspense>
  );

  expect(await screen.findByText("Application settings")).toBeInTheDocument();
  expect(screen.getByTestId("deployed").innerHTML).toBe(
    "Deployed <strong>app:1.0.0</strong> to <strong>eu/test</strong>"
  );

  await userEvent.click(screen.getByRole("combobox"));
  await userEvent.click(screen.getByRole("option", { name: "Nederlands" }));

  expect(await screen.findByText("Applicatie instellingen")).toBeInTheDocument();
  expect(localStorage.getItem("setting.language")).toBe("nl");
});

test("shows a snackbar when browser notifications are blocked", async () => {
  localStorage.removeItem("setting.notification.enabled");
  (window as any).Notification.permission = "denied";
  render(
    <Suspense fallback="loading">
      <SnackbarProvider maxSnack={3}>
        <Settings />
      </SnackbarProvider>
    </Suspense>
  );

  const toggle = await screen.findByRole("checkbox");
  await userEvent.click(toggle);

  expect(
    await screen.findByText("Cannot enable notifications!")
  ).toBeInTheDocument();
  expect(toggle).not.toBeChecked();
});
