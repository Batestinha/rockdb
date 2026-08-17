import type {
  RockdevBoulderRecord,
  RockdevPhotoRecord,
} from "@topomare/contracts";
import { RockdevProtectedPhotoMimeTypeSchema } from "@topomare/contracts";
import {
  Alert,
  Button,
  Card,
  Collapse,
  Empty,
  Form,
  Image,
  Input,
  Modal,
  Skeleton,
  Space,
  Tag,
  Typography,
} from "antd";
import {
  ExternalLink,
  ImagePlus,
  Layers3,
  Mountain,
  PenLine,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { drawpileSessionUrl } from "./config.js";
import {
  authorizePhotoRead,
  createBoulder,
  createTopoLine,
  deletePhoto,
  loadSiteMedia,
  photoDeclaration,
  startTopo,
  uploadPhoto,
} from "./media-api.js";

interface BoulderFields {
  name: string;
  notes?: string;
}

interface LineFields {
  label: string;
  problemName: string;
  gradeSystem?: string;
  gradeValue?: string;
  description?: string;
}

interface DeleteFields {
  reason: string;
}

export function RockdevMediaPanel({
  siteId,
  drawpileClientOrigin,
  drawpileConfigurationError,
}: {
  siteId: string;
  drawpileClientOrigin?: string;
  drawpileConfigurationError?: string;
}) {
  const [media, setMedia] = useState<Awaited<ReturnType<typeof loadSiteMedia>>>();
  const [photoUrls, setPhotoUrls] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [mediaQuery, setMediaQuery] = useState("");
  const [reloadVersion, setReloadVersion] = useState(0);
  const [boulderOpen, setBoulderOpen] = useState(false);
  const [uploadTarget, setUploadTarget] = useState<RockdevBoulderRecord>();
  const [uploadFile, setUploadFile] = useState<File>();
  const [deleteTarget, setDeleteTarget] = useState<RockdevPhotoRecord>();
  const [lineDocumentId, setLineDocumentId] = useState<string>();
  const [boulderForm] = Form.useForm<BoulderFields>();
  const [lineForm] = Form.useForm<LineFields>();
  const [deleteForm] = Form.useForm<DeleteFields>();

  const reload = useCallback(() => setReloadVersion((value) => value + 1), []);

  useEffect(() => setMediaQuery(""), [siteId]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(undefined);
    setPhotoUrls({});
    void loadSiteMedia(siteId, controller.signal)
      .then(async (result) => {
        if (controller.signal.aborted) return;
        setMedia(result);
        const photos = result.boulders.flatMap((boulder) => boulder.photos);
        const authorizations = await Promise.allSettled(
          photos.map(async (photo) => [photo.id, (await authorizePhotoRead(photo.id)).url] as const),
        );
        if (controller.signal.aborted) return;
        setPhotoUrls(
          Object.fromEntries(
            authorizations.flatMap((entry) => entry.status === "fulfilled" ? [entry.value] : []),
          ),
        );
      })
      .catch((caught) => {
        if (!controller.signal.aborted) {
          setError(caught instanceof Error ? caught.message : "Could not load boulders and photos");
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [reloadVersion, siteId]);

  const submitBoulder = async () => {
    const values = await boulderForm.validateFields();
    setBusy(true);
    setError(undefined);
    try {
      await createBoulder(siteId, {
        mutationId: crypto.randomUUID(),
        name: values.name,
        ...(values.notes ? { notes: values.notes } : {}),
      });
      setBoulderOpen(false);
      boulderForm.resetFields();
      reload();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not add boulder");
    } finally {
      setBusy(false);
    }
  };

  const submitUpload = async () => {
    if (!uploadTarget || !uploadFile) return;
    setBusy(true);
    setError(undefined);
    try {
      const declared = await photoDeclaration(uploadFile);
      await uploadPhoto(uploadTarget.id, uploadFile, {
        mutationId: crypto.randomUUID(),
        fileName: uploadFile.name,
        byteSize: uploadFile.size,
        mimeType: RockdevProtectedPhotoMimeTypeSchema.parse(uploadFile.type),
        sha256: declared.sha256,
        width: declared.width,
        height: declared.height,
        capturedAt: new Date(uploadFile.lastModified).toISOString(),
      });
      setUploadTarget(undefined);
      setUploadFile(undefined);
      reload();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not add protected photo");
    } finally {
      setBusy(false);
    }
  };

  const submitDelete = async () => {
    if (!deleteTarget) return;
    const values = await deleteForm.validateFields();
    setBusy(true);
    setError(undefined);
    try {
      await deletePhoto(deleteTarget.id, values.reason);
      setDeleteTarget(undefined);
      deleteForm.resetFields();
      reload();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not delete photo");
    } finally {
      setBusy(false);
    }
  };

  const beginTopo = async (photo: RockdevPhotoRecord) => {
    setBusy(true);
    setError(undefined);
    try {
      await startTopo(photo.id, {
        expectedBackgroundPixelSha256: photo.canonicalPixelSha256,
      });
      reload();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not start topo document");
    } finally {
      setBusy(false);
    }
  };

  const submitLine = async () => {
    if (!lineDocumentId) return;
    const values = await lineForm.validateFields();
    setBusy(true);
    setError(undefined);
    try {
      await createTopoLine(lineDocumentId, {
        mutationId: crypto.randomUUID(),
        label: values.label,
        problemName: values.problemName,
        ...(values.gradeSystem ? { gradeSystem: values.gradeSystem } : {}),
        ...(values.gradeValue ? { gradeValue: values.gradeValue } : {}),
        ...(values.description ? { description: values.description } : {}),
      });
      setLineDocumentId(undefined);
      lineForm.resetFields();
      reload();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not create topo line layer");
    } finally {
      setBusy(false);
    }
  };

  const visibleBoulders = useMemo(() => {
    if (!media) return [];
    const query = mediaQuery.trim().toLocaleLowerCase();
    if (query === "") return media.boulders;
    return media.boulders.filter((boulder) =>
      [
        boulder.name,
        boulder.notes ?? "",
        boulder.source,
        ...boulder.photos.flatMap((photo) => [
          photo.source,
          photo.blobSha256,
          ...photo.drawing?.lines.flatMap((line) => [
            line.stableCode,
            line.problemName,
            line.label,
            line.gradeSystem ?? "",
            line.gradeValue ?? "",
          ]) ?? [],
        ]),
      ].some((value) => value.toLocaleLowerCase().includes(query)),
    );
  }, [media, mediaQuery]);

  if (loading && !media) return <Skeleton active />;

  return (
    <Space direction="vertical" size="middle" className="site-detail-stack">
      {error ? <Alert type="error" showIcon message="Boulder media request failed" description={error} /> : null}
      {media && !media.acceptsNewBoulderMedia ? (
        <Alert type="warning" showIcon message="This busted location cannot accept new boulders, photos, or topo work." />
      ) : null}
      <Space wrap>
        <Typography.Title level={4} className="media-panel-title">Boulders and topo drafts</Typography.Title>
        {media?.capabilities.canAddBoulder ? (
          <Button icon={<Plus size={16} />} onClick={() => setBoulderOpen(true)}>
            Add boulder
          </Button>
        ) : null}
      </Space>
      {media && media.boulders.length > 0 ? (
        <Input
          allowClear
          prefix={<Search size={16} />}
          aria-label="Search boulders, photos, and topo lines"
          placeholder="Search boulders, digests, routes, or grades"
          value={mediaQuery}
          onChange={(event) => setMediaQuery(event.target.value)}
        />
      ) : null}
      {!media || media.boulders.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No boulders have been accepted for this location." />
      ) : visibleBoulders.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No boulders match this search." />
      ) : (
        <Collapse
          items={visibleBoulders.map((boulder) => ({
            key: boulder.id,
            label: (
              <Space wrap>
                <Mountain size={17} />
                <span>{boulder.name}</span>
                <Tag>{boulder.source === "DIRECT" ? "Web" : "Mergin"}</Tag>
                <Tag>{boulder.photos.length} photos</Tag>
              </Space>
            ),
            children: (
              <Space direction="vertical" size="middle" className="site-detail-stack">
                {boulder.notes ? <Typography.Paragraph>{boulder.notes}</Typography.Paragraph> : null}
                {media.capabilities.canAddPhoto ? (
                  <Button icon={<ImagePlus size={16} />} onClick={() => setUploadTarget(boulder)}>
                    Add boulder photo
                  </Button>
                ) : null}
                {boulder.photos.length === 0 ? (
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No protected photos." />
                ) : (
                  boulder.photos.map((photo) => (
                    <Card key={photo.id} size="small" className="photo-card">
                      <div className="photo-card-grid">
                        <div>
                          {photoUrls[photo.id] ? (
                            <Image
                              src={photoUrls[photo.id]!}
                              alt={`Protected boulder photo for ${boulder.name}`}
                              className="boulder-photo"
                              referrerPolicy="no-referrer"
                            />
                          ) : (
                            <Alert type="warning" message="Preview authorization unavailable" />
                          )}
                        </div>
                        <Space direction="vertical" className="site-detail-stack">
                          <Space wrap>
                            <Tag>{photo.source === "DIRECT" ? "Web upload" : "Mergin intake"}</Tag>
                            <Tag color={photo.frozen ? "purple" : "green"}>
                              {photo.frozen ? "Background frozen" : "Uploader deletion available"}
                            </Tag>
                          </Space>
                          <Typography.Text type="secondary">
                            {photo.width} × {photo.height} · {photo.mimeType}
                          </Typography.Text>
                          <Typography.Text code copyable={{ text: photo.blobSha256 }}>
                            Bytes {photo.blobSha256.slice(0, 12)}…
                          </Typography.Text>
                          {photo.drawing ? (
                            <>
                              <Alert
                                type="info"
                                showIcon
                                message="Immutable background"
                                description="The photo is the locked bottom layer. Every draft line is provisioned as its own Drawpile layer."
                              />
                              <Space wrap>
                                {media.capabilities.canDrawTopo && ["PENDING_PROVISION", "ACTIVE"].includes(photo.drawing.state) ? (
                                  <Button icon={<PenLine size={16} />} onClick={() => setLineDocumentId(photo.drawing!.id)}>
                                    Add line layer
                                  </Button>
                                ) : null}
                                {photo.drawing.drawpileSessionUlid && drawpileClientOrigin ? (
                                  <Button
                                    type="primary"
                                    icon={<ExternalLink size={16} />}
                                    href={drawpileSessionUrl(drawpileClientOrigin, photo.drawing.drawpileSessionUlid)}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                  >
                                    Open Drawpile
                                  </Button>
                                ) : null}
                              </Space>
                              {photo.drawing.drawpileSessionUlid === undefined ? (
                                <Typography.Text type="secondary">
                                  Drawpile provisioning is {photo.drawing.state.toLowerCase().replace("_", " ")}.
                                </Typography.Text>
                              ) : null}
                              {photo.drawing.lines.length === 0 ? (
                                <Typography.Text type="secondary">No route layers yet.</Typography.Text>
                              ) : (
                                <Space direction="vertical" className="site-detail-stack">
                                  {photo.drawing.lines.map((line) => (
                                    <Space key={line.id} wrap>
                                      <Layers3 size={15} />
                                      <Typography.Text strong>{line.stableCode} · {line.problemName}</Typography.Text>
                                      <Tag>{line.label}</Tag>
                                      {line.gradeValue ? <Tag color="blue">{line.gradeSystem} {line.gradeValue}</Tag> : null}
                                      <Tag>{line.drawpileLayerId ? `Layer ${line.drawpileLayerId}` : "Layer provisioning"}</Tag>
                                    </Space>
                                  ))}
                                </Space>
                              )}
                            </>
                          ) : photo.canStartTopo ? (
                            <Button
                              type="primary"
                              ghost
                              icon={<Layers3 size={16} />}
                              loading={busy}
                              onClick={() => void beginTopo(photo)}
                            >
                              Start topo
                            </Button>
                          ) : null}
                          {photo.canDelete ? (
                            <Button danger icon={<Trash2 size={16} />} onClick={() => setDeleteTarget(photo)}>
                              Delete photo
                            </Button>
                          ) : null}
                          {photo.frozen && !media.capabilities.isAdmin ? (
                            <Typography.Text type="secondary">
                              Once topo work begins, only a Rockdev administrator can delete this photo.
                            </Typography.Text>
                          ) : null}
                        </Space>
                      </div>
                    </Card>
                  ))
                )}
              </Space>
            ),
          }))}
        />
      )}
      {drawpileConfigurationError ? (
        <Alert type="warning" showIcon message="Drawpile client unavailable" description={drawpileConfigurationError} />
      ) : null}

      <Modal
        title="Add boulder"
        open={boulderOpen}
        okText="Add boulder"
        confirmLoading={busy}
        onOk={() => void submitBoulder()}
        onCancel={() => {
          setBoulderOpen(false);
          boulderForm.resetFields();
        }}
        destroyOnHidden
      >
        <Form<BoulderFields> form={boulderForm} layout="vertical">
          <Form.Item name="name" label="Boulder name" rules={[{ required: true, max: 240, whitespace: true }]}>
            <Input autoFocus />
          </Form.Item>
          <Form.Item name="notes" label="Working notes" rules={[{ max: 10000 }]}>
            <Input.TextArea rows={4} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={uploadTarget ? `Add photo · ${uploadTarget.name}` : "Add boulder photo"}
        open={uploadTarget !== undefined}
        okText="Verify and upload"
        okButtonProps={{ disabled: uploadFile === undefined }}
        confirmLoading={busy}
        onOk={() => void submitUpload()}
        onCancel={() => {
          setUploadTarget(undefined);
          setUploadFile(undefined);
        }}
        destroyOnHidden
      >
        <Space direction="vertical" className="site-detail-stack">
          <Alert
            type="info"
            showIcon
            message="Protected original"
            description="Topomare declares the file digest and dimensions before upload, then independently verifies the stored bytes and decoded pixels."
          />
          <label htmlFor="rockdev-photo-file">Boulder photo</label>
          <input
            id="rockdev-photo-file"
            type="file"
            accept="image/jpeg,image/png,image/webp"
            aria-label="Choose boulder photo"
            onChange={(event) => setUploadFile(event.target.files?.[0])}
          />
        </Space>
      </Modal>

      <Modal
        title="Delete protected photo"
        open={deleteTarget !== undefined}
        okText="Delete photo"
        okButtonProps={{ danger: true }}
        confirmLoading={busy}
        onOk={() => void submitDelete()}
        onCancel={() => {
          setDeleteTarget(undefined);
          deleteForm.resetFields();
        }}
        destroyOnHidden
      >
        <Form<DeleteFields> form={deleteForm} layout="vertical">
          <Form.Item name="reason" label="Deletion reason" rules={[{ required: true, max: 2000, whitespace: true }]}>
            <Input.TextArea autoFocus rows={4} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="Add separate topo line layer"
        open={lineDocumentId !== undefined}
        okText="Create line layer"
        confirmLoading={busy}
        onOk={() => void submitLine()}
        onCancel={() => {
          setLineDocumentId(undefined);
          lineForm.resetFields();
        }}
        destroyOnHidden
      >
        <Alert
          type="info"
          showIcon
          message="One route, one layer"
          description="This creates a stable semantic line and queues exactly one dedicated Drawpile route layer."
        />
        <Form<LineFields> form={lineForm} layout="vertical" className="line-form">
          <Form.Item name="problemName" label="Problem name" rules={[{ required: true, max: 240, whitespace: true }]}>
            <Input autoFocus />
          </Form.Item>
          <Form.Item name="label" label="Layer label" rules={[{ required: true, max: 120, whitespace: true }]}>
            <Input placeholder="Short label visible in Drawpile" />
          </Form.Item>
          <Space align="start" wrap>
            <Form.Item name="gradeSystem" label="Grade system" rules={[{ max: 50 }]}>
              <Input placeholder="Font" />
            </Form.Item>
            <Form.Item name="gradeValue" label="Draft grade" rules={[{ max: 50 }]}>
              <Input placeholder="6B" />
            </Form.Item>
          </Space>
          <Form.Item name="description" label="Draft notes" rules={[{ max: 10000 }]}>
            <Input.TextArea rows={3} />
          </Form.Item>
        </Form>
      </Modal>
    </Space>
  );
}
