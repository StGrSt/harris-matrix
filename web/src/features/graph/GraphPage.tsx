import { IconChartDots3 } from '@tabler/icons-react';

import { ViewPage } from '../../app/components/ViewChrome';
import type { Feature } from '../../app/featureRegistry';
import { i18n } from '../../i18n';
import { GraphView } from './GraphView';

export default function GraphPage() {
    return (
        <ViewPage>
            <GraphView />
        </ViewPage>
    );
}

export const feature: Feature = {
    id: 'graph',
    path: '/app/project/graph',
    layout: 'app',
    scope: 'project',
    element: <GraphPage />,
    nav: {
        get label() { return i18n.t('graph:nav.label'); },
        Icon: IconChartDots3,
        order: 10,
        get section() { return i18n.t('common:navSection.work'); },
    },
};
