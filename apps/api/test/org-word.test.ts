// D124 step 5: inside a workspace (Free / Pro) "organization" reads "workspace" -- pt-BR with articles in agreement.
import { describe, expect, test } from "bun:test";
import { asWorkspace, orgKindOf } from "@zc8/types";

describe("organization -> workspace", () => {
  test("plans", () => {
    expect([orgKindOf("free"), orgKindOf("pro"), orgKindOf("education"), orgKindOf("enterprise"), orgKindOf(null)]).toEqual(["workspace", "workspace", "organization", "organization", "workspace"]);
  });
  test("English", () => {
    expect(asWorkspace("Share this organization's data with another organization.", "en")).toBe("Share this workspace's data with another workspace.");
    expect(asWorkspace("Organizations and an organization", "en")).toBe("Workspaces and a workspace");
    expect(asWorkspace("Reorganization stays", "en")).toBe("Reorganization stays");
  });
  test("Portuguese", () => {
    expect(asWorkspace("Os dados da sua organização", "pt-BR")).toBe("Os dados do seu espaço");
    expect(asWorkspace("A organização inteira usa este app", "pt-BR")).toBe("O espaço inteiro usa este app");
    expect(asWorkspace("Compartilhe os dados desta organização com outra organização.", "pt-BR")).toBe("Compartilhe os dados deste espaço com outro espaço.");
    expect(asWorkspace("Membros da organização", "pt-BR")).toBe("Membros do espaço");
    expect(asWorkspace("Organização", "pt-BR")).toBe("Espaço");
    expect(asWorkspace("todas as organizações", "pt-BR")).toBe("todos os espaços");
    expect(asWorkspace("à organização e pela organização", "pt-BR")).toBe("ao espaço e pelo espaço");
  });
});
