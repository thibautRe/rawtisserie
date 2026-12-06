import { Box, IconButton, Menu, Portal, Text } from '@chakra-ui/react';
import { Images, LogIn, LogOut, Settings, ShieldCheck } from 'lucide-react';
import { memo } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useLogout, useMe, useStorage } from '../api/hooks.ts';
import { libraryPath } from '../library/libraryView.ts';
import { LogoMark } from './Logo.tsx';
import { StorageMeter } from './StorageMeter.tsx';

/**
 * App navigation and account, folded into one button at the start of each page's
 * toolbar (there is no app-wide header, to leave the vertical space to photos).
 */
export const AppMenu = memo(function AppMenu() {
  const { data: user } = useMe();
  const { data: storage } = useStorage(!!user);
  const logout = useLogout();
  const navigate = useNavigate();
  const { pathname } = useLocation();

  return (
    // Through `onSelect`, not the items' `onClick`: a disabled item still gets the click.
    <Menu.Root
      onSelect={({ value }) => {
        if (value === 'library') void navigate(libraryPath());
        else if (value === 'settings') void navigate('/settings');
        else if (value === 'admin') void navigate('/admin');
        else if (value === 'logout') logout.mutate(undefined, { onSuccess: () => void navigate('/login') });
        else if (value === 'login') void navigate('/login');
      }}
    >
      <Menu.Trigger asChild>
        <IconButton aria-label="RAWtisserie menu" title="RAWtisserie" size="sm" variant="ghost">
          <LogoMark size={30} />
        </IconButton>
      </Menu.Trigger>
      <Portal>
        <Menu.Positioner>
          <Menu.Content minW="52">
            {user ? (
              <>
                <Menu.Item value="library" disabled={pathname === '/'}>
                  <Images /> Library
                </Menu.Item>
                <Menu.Separator />
                <Box px="2" py="1.5">
                  <Text textStyle="sm">{user.displayName}</Text>
                  <Text textStyle="xs" color="fg.muted">
                    {user.email}
                  </Text>
                  {storage && (
                    <Box mt="2">
                      <StorageMeter usage={storage} />
                    </Box>
                  )}
                </Box>
                <Menu.Item value="settings" disabled={pathname.startsWith('/settings')}>
                  <Settings /> Settings
                </Menu.Item>
                {user.isAdmin && (
                  <Menu.Item value="admin" disabled={pathname === '/admin'}>
                    <ShieldCheck /> Admin
                  </Menu.Item>
                )}
                <Menu.Item value="logout">
                  <LogOut /> Log out
                </Menu.Item>
              </>
            ) : (
              <Menu.Item value="login">
                <LogIn /> Log in
              </Menu.Item>
            )}
          </Menu.Content>
        </Menu.Positioner>
      </Portal>
    </Menu.Root>
  );
});
