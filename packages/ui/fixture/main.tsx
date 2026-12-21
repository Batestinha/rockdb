import * as React from "react";
import { createRoot } from "react-dom/client";
import { Bell, Users, MessageSquare, CalendarDays } from "lucide-react";
import { Plus, Search, Settings, Trash2 } from "../src/icons.js";
import "./fixture.css";
import {
  Alert, Application, useFeedback, SuggestionInput, Avatar, Badge, Button, Calendar, Card, Checkbox, Accordion,
  AppearanceProvider, Field, useFormController, Descriptions, Divider, DrawerPanel, ActionMenu, Empty, Form, Image, Input,
  InputNumber, RecordList, AdwaitaNavigation, ConfirmationDialog, Pager, ConfirmAction, Progress, QRCode, Result, Segmented, ComboBox,
  Skeleton, Slider, Space, LoadingIndicator, Statistic, Steps, Switch, DataTable, ViewTabs, Tag, Timeline, Tooltip, Tree,
  Heading as Title, BodyText as Text, BodyParagraph as Paragraph, TextLink as Link, ListRowContent,
  ListRow, TextArea, PasswordField, FileDrop, RadioGroup,
} from "../src/index.js";

const params = new URLSearchParams(location.search);
const open = params.get("open");

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-4">
      <Title level={4}>{title}</Title>
      {children}
    </section>
  );
}

function Fixture() {
  const { toast } = useFeedback();
  const form = useFormController();
  const [modalOpen, setModalOpen] = React.useState(open === "modal");
  const [drawerOpen, setDrawerOpen] = React.useState(open === "drawer");
  const [selectValue, setSelectValue] = React.useState<string[]>(["walk-sat", "climb"]);
  const [seg, setSeg] = React.useState<string | number>("Week");
  const groups = [
    { value: "walk-sat", label: "Saturday walks" }, { value: "climb", label: "Climbing crew" },
    { value: "board", label: "Board games" }, { value: "news", label: "Announcements" },
  ];
  return (
    <div className="flex min-h-screen max-sm:flex-col">
      <aside className="w-72 shrink-0 border-e border-divider bg-view-bg py-4 max-sm:hidden">
        <div className="px-7 pb-4 text-heading font-medium">Operator console</div>
        <AdwaitaNavigation label="Console pages" destinations={[
          { id: "chats", href: "#chats", label: "Chats", icon: <MessageSquare />, active: true },
          { id: "people", href: "#people", label: "People", icon: <Users /> },
          { id: "events", href: "#events", label: "Events", icon: <CalendarDays /> },
          { id: "settings", href: "#settings", label: "Settings", icon: <Settings /> },
        ]} />
      </aside>
      <main className="mx-auto flex w-full max-w-5xl min-w-0 flex-col gap-10 p-6 max-sm:p-4">
        <div className="flex items-center gap-3">
          <Title level={2} className="flex-1">Adwaita controls</Title>
          <Badge count={4}><Button variant="text" circular icon={<Bell />} aria-label="Notifications" /></Badge>
          <Avatar>MG</Avatar>
        </div>

        <Section title="Buttons">
          <Space wrap>
            <Button variant="primary" icon={<Plus />}>Primary</Button>
            <Button variant="tonal">Tonal</Button>
            <Button>Default</Button>
            <Button variant="dashed">Dashed</Button>
            <Button variant="text">Text</Button>
            <Button variant="link">Link</Button>
            <Button destructive icon={<Trash2 />}>Delete</Button>
            <Button variant="primary" busy>Saving</Button>
            <Button disabled>Disabled</Button>
            <Button size="small">Small</Button>
          </Space>
          <Space wrap>
            <ActionMenu activation="hover" actions={[{ key: "a", label: "Rename" }, { key: "b", label: "Duplicate" }, { key: "divider", type: "divider" }, { key: "c", label: "Delete", danger: true }]}>
              <Button>Dropdown</Button>
            </ActionMenu>
            <Tooltip title="Tooltip text"><Button>Tooltip</Button></Tooltip>
            <ConfirmAction confirm={{ onPress: () => toast.success("Deleted") }} title="Delete this group?" detail="Members stay in WhatsApp."><Button destructive>Ask before deleting</Button></ConfirmAction>
            <Button onClick={() => setModalOpen(true)}>Open modal</Button>
            <Button onClick={() => setDrawerOpen(true)}>Open drawer</Button>
            <Button onClick={() => toast.success("Saved")}>Toast</Button>
          </Space>
        </Section>

        <Section title="Typography">
          <Title level={1}>Headline</Title>
          <Title level={3}>Title large</Title>
          <Paragraph>Body text in the console palette. <Text strong>Strong</Text>, <Text type="secondary">secondary</Text>, <Text type="danger">danger</Text>, <Text code>code</Text>, <Link href="#">link</Link>.</Paragraph>
          <Text copyable>+351 912 345 678</Text>
        </Section>

        <Section title="Inputs">
          <div className="grid grid-cols-2 gap-4 max-sm:grid-cols-1">
            <Input placeholder="Group name" />
            <Input prefix={<Search size={18} />} placeholder="Search" allowClear />
            <PasswordField placeholder="Password" />
            <InputNumber min={0} max={3600} defaultValue={240} trailingAddon="per hour" />
            <ComboBox placeholder="One group" options={groups} clearable />
            <ComboBox multiple aria-label="Groups to include" options={groups} value={selectValue} onChange={setSelectValue} clearable />
            <ComboBox multiple allowCustomValues aria-label="Tags" placeholder="Tags" options={[]} separators={[","]} />
            <SuggestionInput placeholder="Autocomplete" options={groups.map((g) => ({ value: g.label }))} />
            <TextArea rows={3} placeholder="Description" showCount maxLength={200} />
            <div className="flex flex-col gap-3">
              <Space wrap><Checkbox defaultChecked>Checkbox</Checkbox><Checkbox>Off</Checkbox><Switch aria-label="Notifications" defaultChecked /><Switch aria-label="Sounds" size="small" /></Space>
              <RadioGroup defaultValue="a" options={[{ value: "a", label: "Daily" }, { value: "b", label: "Weekly" }]} />
              <RadioGroup appearance="segmented" defaultValue="x" options={[{ value: "x", label: "Day" }, { value: "y", label: "Week" }, { value: "z", label: "Month" }]} />
              <Segmented options={["Day", "Week", "Month"]} value={seg} onChange={setSeg} />
              <Slider aria-label="Volume" defaultValue={30} />
            </div>
          </div>
        </Section>

        <Section title="Form">
          <Card>
            <Form controller={form} layout="vertical" defaultValues={{ name: "Saturday walks", limit: 240, notify: true }} onValidSubmit={() => toast.success("Saved")}>
              <div className="grid grid-cols-2 gap-x-4 max-sm:grid-cols-1">
                <Field name="name" label="Group name" rules={[{ required: true }, { max: 25 }]}><Input /></Field>
                <Field name="limit" label="Messages per hour" description="Higher needs a console change."><InputNumber min={0} /></Field>
                <Field name="email" label="Contact email" rules={[{ type: "email" }, { required: true, message: "Enter an email" }]}><Input /></Field>
                <Field name="notify" label="Notify members" bindChecked><Switch /></Field>
              </div>
              <Space><Button variant="primary" type="submit">Save</Button><Button onClick={() => form.reset()}>Reset</Button></Space>
            </Form>
          </Card>
        </Section>

        <Section title="Feedback">
          <Alert tone="info" withIcon title="Console-only release" detail="Bots keep running while the console restarts." />
          <Alert tone="success" withIcon title="Plugin installed" />
          <Alert tone="warning" withIcon title="WhatsApp rate limit reached" action={<Button size="small">Details</Button>} dismissible />
          <Alert tone="error" withIcon title="Start failed" />
          <Space wrap>
            <Tag>Default</Tag><Tag color="green">Live</Tag><Tag color="orange">Held</Tag><Tag color="red">Failed</Tag><Tag color="blue">Queued</Tag><Tag closable>Closable</Tag>
          </Space>
          <div className="grid grid-cols-3 gap-4 max-sm:grid-cols-1">
            <Card size="small"><Statistic title="Messages today" value={1240} /></Card>
            <Card size="small"><Progress percent={64} /><Progress percent={100} status="success" /></Card>
            <Card size="small"><Space><LoadingIndicator /><span>Loading…</span></Space></Card>
          </div>
          <div className="grid grid-cols-2 gap-4 max-sm:grid-cols-1">
            <Card size="small"><Empty description="No events yet" /></Card>
            <Card size="small"><Skeleton /></Card>
          </div>
          <Card size="small"><Result status="success" title="Release live" subTitle="core 1a2b3c4d at 21:30Z" extra={<Button variant="primary">Open bots</Button>} /></Card>
        </Section>

        <Section title="Data">
          <ViewTabs views={[
            { key: "overview", label: "Overview", children: (
              <Descriptions column={2} items={[
                { label: "Bot", children: "MAG" }, { label: "Status", children: <Tag color="green">Live</Tag> },
                { label: "Groups", children: 14 }, { label: "Last restart", children: "21:12Z" },
              ]} />
            ) },
            { key: "members", label: "Members" },
            { key: "history", label: "History" },
          ]} />
          <Card title="Groups" extra={<Button variant="link">View all</Button>}>
            <RecordList records={groups} renderRow={(g) => (
              <ListRow actions={[<Button key="e" variant="text" size="small">Edit</Button>]}>
                <ListRowContent avatar={<Avatar>{g.label[0]}</Avatar>} title={g.label} description={`${g.value}@g.us`} />
              </ListRow>
            )} />
          </Card>
          <Accordion defaultValue={["a"]} sections={[
            { key: "a", label: "Pacing", children: <Text>Standard tier, 240 sends per hour.</Text> },
            { key: "b", label: "Permissions", children: <Text>Allow by default.</Text>, extra: <Tag>3</Tag> },
          ]} />
          <DataTable getRowKey="id" pager={{ pageSize: 3 }} columns={[
            { title: "Job", field: "job" }, { title: "Bot", field: "bot" },
            { title: "Status", field: "status", render: (s: string) => <Tag color={s === "done" ? "green" : "blue"}>{s}</Tag> },
            { title: "Took", field: "ms", align: "right", compare: (a: { ms: number }, b: { ms: number }) => a.ms - b.ms },
          ]} records={[
            { id: 1, job: "outbox.send", bot: "MAG", status: "done", ms: 120 }, { id: 2, job: "plugin.job", bot: "GIZ", status: "queued", ms: 0 },
            { id: 3, job: "flowSession.expire", bot: "MAG", status: "done", ms: 40 }, { id: 4, job: "contacts.refresh", bot: "GIZ", status: "done", ms: 900 },
          ]} />
          <Pager total={120} pageSizes={[10, 20, 50, 100]} />
          <div className="grid grid-cols-2 gap-6 max-sm:grid-cols-1">
            <Steps current={1} direction="vertical" items={[{ title: "Poll", description: "Sent 12-12" }, { title: "Close", description: "Today 18:00" }, { title: "Announce" }]} />
            <Timeline items={[{ children: "Release built", label: "21:01" }, { children: "Bots restarted", label: "21:12", color: "green" }, { children: "Smoke check", label: "21:20", color: "gray" }]} />
          </div>
          <Tree defaultExpandAll selectedKeys={["mag-1"]} treeData={[
            { key: "crew", title: "Crew", children: [{ key: "mag", title: "MAG", children: [{ key: "mag-1", title: "Saturday walks", isLeaf: true }] }, { key: "giz", title: "GIZ", isLeaf: true }] },
          ]} />
        </Section>

        <Section title="Misc">
          <div className="grid grid-cols-2 gap-6 max-sm:grid-cols-1">
            <FileDrop />
            <Space align="start"><QRCode value="https://chat.whatsapp.com/example" size={120} /><Image width={120} height={120} className="rounded-md object-cover" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1'%3E%3Crect width='1' height='1' fill='%2358c59d'/%3E%3C/svg%3E" alt="" /></Space>
          </div>
          <Calendar renderDay={(d) => (d.endsWith("-13") ? <Badge status="success" text="Walk" /> : null)} />
        </Section>
        <Divider />
      </main>

      <ConfirmationDialog confirm={{ label: "Save", onPress: () => setModalOpen(false) }} open={modalOpen} title="Rename group" onDismiss={() => setModalOpen(false)}>
        <Form layout="vertical"><Field label="Name"><Input defaultValue="Saturday walks" /></Field></Form>
        <Text type="secondary">WhatsApp limits group names to 100 characters.</Text>
      </ConfirmationDialog>
      <DrawerPanel open={drawerOpen} title="Group settings" onDismiss={() => setDrawerOpen(false)} actions={<Space><Button variant="primary">Save</Button><Button onClick={() => setDrawerOpen(false)}>Cancel</Button></Space>}>
        <Form layout="vertical">
          <Field label="Description"><TextArea rows={4} /></Field>
          <Field label="Who can send"><ComboBox defaultValue="all" options={[{ value: "all", label: "All members" }, { value: "admins", label: "Admins only" }]} /></Field>
        </Form>
      </DrawerPanel>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<AppearanceProvider app="ui-gallery" theme={params.get("theme") === "light" ? "light" : "dark"}><Application><Fixture /></Application></AppearanceProvider>);
