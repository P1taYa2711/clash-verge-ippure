import { Box, Grid } from '@mui/material'
import { useTranslation } from 'react-i18next'

import { BasePage } from '@/components/base'
import SettingClash from '@/components/setting/setting-clash'
import SettingSystem from '@/components/setting/setting-system'
import SettingVergeAdvanced from '@/components/setting/setting-verge-advanced'
import SettingVergeBasic from '@/components/setting/setting-verge-basic'
import { SettingsSearch } from '@/components/setting/settings-search'
import { showNotice } from '@/services/notice-service'

const SettingPage = () => {
  const { t } = useTranslation()

  const onError = (err: any) => {
    showNotice.error(err)
  }

  const cardSx = {
    borderRadius: '14px',
    backgroundColor: 'var(--cv-card-bg)',
    border: '1px solid var(--cv-border-color)',
  }

  return (
    <SettingsSearch>
      {(searchHeader, results, hidden) => (
        <BasePage
          title={t('settings.page.title')}
          header={
            <Box
              sx={{
                display: 'flex',
                gap: 1,
                flexWrap: 'wrap',
                alignItems: 'center',
              }}
            >
              {searchHeader}
            </Box>
          }
        >
          {results}
          <Grid
            container
            spacing={2}
            columns={{ xs: 6, sm: 6, md: 12 }}
            sx={{ display: hidden ? 'none' : undefined }}
          >
            <Grid className="cv-layer" size={6}>
              <Box
                className="cv-surface cv-glint"
                sx={{ ...cardSx, marginBottom: 2 }}
              >
                <SettingSystem onError={onError} />
              </Box>
              <Box className="cv-surface cv-glint" sx={cardSx}>
                <SettingClash onError={onError} />
              </Box>
            </Grid>
            <Grid className="cv-layer" size={6}>
              <Box
                className="cv-surface cv-glint"
                sx={{ ...cardSx, marginBottom: 2 }}
              >
                <SettingVergeBasic onError={onError} />
              </Box>
              <Box className="cv-surface cv-glint" sx={cardSx}>
                <SettingVergeAdvanced onError={onError} />
              </Box>
            </Grid>
          </Grid>
        </BasePage>
      )}
    </SettingsSearch>
  )
}

export default SettingPage
