import {
  photoContentTypes,
  PHOTO_MAX_BYTES,
  updateBusinessInputSchema,
  type UpdateBusinessInput,
} from '@waver/shared';
import {
  Avatar,
  Button,
  Card,
  Col,
  Flex,
  Form,
  Input,
  Row,
  Select,
  Typography,
  Upload,
} from 'antd';
import { useState } from 'react';
import { useBusiness, useBusinessActions } from '../../api/businesses.ts';
import { showFieldErrors } from '../../api/client.ts';
import { SlugField } from '../../components/slug-field.tsx';
import { publicUrl, zodRule } from '../../forms.ts';
import { usePanel, useNotify } from './panel-context.ts';
import { timezoneOptions } from './timezones.ts';
import { ProgressButton, SavedPulse } from '../../craft/index.tsx';

const fields = updateBusinessInputSchema.shape;

export function BusinessSection() {
  const { businessId, isAdmin } = usePanel();
  const { data } = useBusiness(businessId);
  const { update, uploadPhoto } = useBusinessActions(businessId);
  const notify = useNotify();
  const [savedAt, setSavedAt] = useState(0);
  const [form] = Form.useForm<UpdateBusinessInput>();
  if (!data) return null;
  const { business } = data;

  const onFinish = (values: UpdateBusinessInput) => {
    update.mutate(values, {
      onSuccess: () => {
        setSavedAt(Date.now());
        notify.ok('Datos guardados')();
      },
      onError: (error) => {
        if (!showFieldErrors(form, error)) notify.fail(error);
      },
    });
  };

  return (
    <Flex vertical gap="middle">
      <Typography.Title level={3}>Datos del negocio</Typography.Title>
      <Card>
        <Flex gap="middle" align="center" wrap>
          <Avatar size={96} src={business.photoUrl ?? undefined} shape="square">
            {business.name.slice(0, 1)}
          </Avatar>
          {isAdmin && (
            <Upload
              accept={photoContentTypes.join(',')}
              showUploadList={false}
              beforeUpload={(file) => {
                if (file.size > PHOTO_MAX_BYTES) {
                  notify.fail(new Error('La foto puede pesar hasta 2 MB'));
                } else {
                  uploadPhoto.mutate(file, {
                    onSuccess: notify.ok('Foto actualizada'),
                    onError: notify.fail,
                  });
                }
                return false;
              }}
            >
              <Button loading={uploadPhoto.isPending}>Cambiar la foto</Button>
            </Upload>
          )}
          <Typography.Text type="secondary">
            Enlace para tus clientes:{' '}
            <Typography.Text copyable>{publicUrl(business.slug)}</Typography.Text>
          </Typography.Text>
        </Flex>
      </Card>
      <Card>
        <Form
          form={form}
          layout="vertical"
          disabled={!isAdmin}
          onFinish={onFinish}
          initialValues={{
            name: business.name,
            slug: business.slug,
            timezone: business.timezone,
            description: business.description ?? '',
            address: business.address ?? '',
            phone: business.phone ?? '',
            bookingInfoText: business.bookingInfoText ?? '',
            infoText: business.infoText ?? '',
          }}
        >
          <Row gutter={16}>
            <Col xs={24} md={12}>
              <Form.Item name="name" label="Nombre" rules={[zodRule(fields.name.unwrap())]}>
                <Input maxLength={80} />
              </Form.Item>
            </Col>
            <Col xs={24} md={12}>
              <SlugField
                rule={zodRule(fields.slug.unwrap())}
                extra="Si lo cambiás, el enlace viejo sigue funcionando y lleva al nuevo."
              />
            </Col>
            <Col xs={24} md={12}>
              <Form.Item name="timezone" label="Zona horaria">
                <Select showSearch options={timezoneOptions} />
              </Form.Item>
            </Col>
            <Col xs={24} md={12}>
              <Form.Item name="phone" label="Teléfono">
                <Input maxLength={30} />
              </Form.Item>
            </Col>
            <Col xs={24}>
              <Form.Item name="address" label="Dirección">
                <Input maxLength={200} />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="description" label="Descripción">
            <Input.TextArea maxLength={1000} autoSize={{ minRows: 2, maxRows: 6 }} />
          </Form.Item>
          <Form.Item
            name="bookingInfoText"
            label="Información importante"
            extra="Se muestra al reservar (por ejemplo: «Llegá 5 minutos antes»)."
          >
            <Input.TextArea maxLength={2000} autoSize={{ minRows: 2, maxRows: 6 }} />
          </Form.Item>
          <Form.Item
            name="infoText"
            label="Información para el chat"
            extra="Políticas, formas de pago, estacionamiento, preguntas frecuentes… El bot busca acá lo que le preguntan. Separá los temas con un título que empiece con # (por ejemplo: «# Formas de pago»)."
          >
            <Input.TextArea maxLength={20000} showCount autoSize={{ minRows: 4, maxRows: 14 }} />
          </Form.Item>
          {isAdmin && (
            <Flex align="center" gap="middle">
              <ProgressButton type="primary" htmlType="submit" busy={update.isPending}>
                Guardar
              </ProgressButton>
              <SavedPulse at={savedAt} />
            </Flex>
          )}
        </Form>
      </Card>
    </Flex>
  );
}
