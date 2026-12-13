import {
  Button,
  Group,
  Stack,
} from "@mantine/core";
import {
  IconLayoutDashboard,
  IconListCheck,
  IconTrash,
} from "@tabler/icons-react";
import { useMemo, useState } from "react";

import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { PageHeader } from "../../app/components/PageHeader";
import { ClearStructureModal } from "./ClearStructureModal";
import { useClearCounts } from "./useClearCounts";
import { NextStepsCard } from "./NextStepsCard";
import { ProjectNavCards } from "./ProjectNavCards";
import classes from "./ProjectDashboard.module.css";
import type { Feature } from "../../app/featureRegistry";
import { i18n } from "../../i18n";
import { useAppSelector } from "../../state/hooks/redux";
import { selectEdges } from "../../state/slices/graphSlice";
import { selectActiveProject } from "../../state/slices/projectsSlice";
import { selectSameAsPairs } from "../../state/slices/sameAsSlice";
import { selectAllSus } from "../../state/slices/suSlice";
import { computeRedundantEdgeIdsAcrossSameAs } from "../../state/utils/graphValidation";
import { buildSameAsRep } from "../../state/utils/sameAs";


export default function ProjectDashboardPage() {
  const { t } = useTranslation(["app", "common", "graph"]);
  const navigate = useNavigate();
  const project = useAppSelector(selectActiveProject);
  const [clearOpen, setClearOpen] = useState(false);

  // Counts come from the *working* slices so edits show up immediately,
  // without waiting for the user to hit "Speichern".
  const sus = useAppSelector(selectAllSus);
  const edges = useAppSelector(selectEdges);
  const sameAs = useAppSelector(selectSameAsPairs);

  // Klassen-Ebene wie Adapter und Relationen-Screen (2026-10-18).
  const redundantCount = useMemo(
    () => computeRedundantEdgeIdsAcrossSameAs(edges, buildSameAsRep(sameAs, sus.map(s => s.id))).size,
    [edges, sameAs, sus],
  );

  const clearCounts = useClearCounts();

  // Route guard ensures project is set when this renders, but TS doesn't know.
  if (!project) return null;

  return (
    <Stack gap="md">
      <PageHeader
        title={project.name}
        subtitle={t("projectDashboard.subtitle")}
        actions={
          <Group gap="xs">
            {/* Prüfbericht des Graphen (2026-12-01: aus dem Graph-Kopf hierher): der Bericht
                hängt am gerechneten Layout — der Knopf öffnet ihn im Graph-Screen. */}
            <Button
              variant="default"
              leftSection={<IconListCheck size={16} />}
              disabled={edges.length === 0}
              onClick={() => navigate("/app/project/graph?audit=1")}
            >
              {t("graph:header.auditReport")}
            </Button>
            <Button
              color="red"
              variant="subtle"
              leftSection={<IconTrash size={16} />}
              disabled={clearCounts.total === 0}
              onClick={() => setClearOpen(true)}
            >
              {t("projectDashboard.clearTitle")} …
            </Button>
          </Group>
        }
      />

      {/* EIN BILDSCHIRM (2026-11-18, alles übersichtlich auf einem Bildschirm):
          links die Bereichs-Karten, rechts „Als Nächstes“; „Struktur löschen“ im Kopf. */}
      <div className={classes.layout}>
        <ProjectNavCards redundantCount={redundantCount} />
        <NextStepsCard />
      </div>

      <ClearStructureModal opened={clearOpen} onClose={() => setClearOpen(false)} projectName={project.name} />
    </Stack>
  );
}

export const feature: Feature = {
  id: "projectDashboard",
  path: "/app/project/dashboard",
  layout: "app",
  scope: "project",
  element: <ProjectDashboardPage />,
  nav: {
    get label() {
      return i18n.t("app:nav.projectOverview");
    },
    Icon: IconLayoutDashboard,
    order: 0,
  },
};
